"""Accounts, sign-in, sessions, devices and the team."""

from __future__ import annotations

import hashlib
import hmac
import secrets
import sqlite3
import uuid
from typing import Any

from sotto_worker.cloud import auth
from sotto_worker.cloud import db as dbm
from sotto_worker.cloud import passwords as _passwords
from sotto_worker.cloud.db import (
    DAY_MS,
    EMAIL,
    PLATFORMS,
    CloudError,
    Principal,
    Repository,
    _clean,
    _hash_pw,
    _token_hash,
)
from sotto_worker.cloud.passwords import (
    DUMMY_HASH,
    hash_password,
    new_temporary_password,
    password_problem,
    verify_password,
)

SESSION_DAYS = 30

OWNER_SESSION_HOURS = 12

ROLES = ("admin", "manager", "agent")

RESET_TTL_MS = 30 * 60_000


def _pair_out(access: str, refresh: str, t: int) -> dict[str, Any]:
    return {
        "token": access,
        "refresh_token": refresh,
        "access_expires_at": t + auth.ACCESS_TTL_MS,
        "refresh_expires_at": t + auth.REFRESH_TTL_MS,
    }


OTP_TTL_MS = 10 * 60_000  # a sign-in code works for 10 minutes

OTP_MAX_ATTEMPTS = 5  # then the code is spent; ask for a new one

OTP_PURPOSES = ("signup", "login")

_ORIG_VERIFY_PASSWORD = verify_password


def _verify_pw(password: str, stored: str) -> bool:
    if verify_password is not _ORIG_VERIFY_PASSWORD:
        return verify_password(password, stored)
    return _passwords.verify_password(password, stored)


class AuthRepository(Repository):
    def _new_user(
        self,
        db: sqlite3.Connection,
        *,
        company_id: str | None,
        email: str,
        name: str,
        password: str = "",
        pw_hash: str | None = None,
        role: str,
        must_change: bool = False,
    ) -> str:
        email = _clean(email, "email", 254).lower()
        if not EMAIL.match(email):
            raise CloudError("invalid", "enter a valid email address")
        if pw_hash is None:
            problem = password_problem(password)
            if problem:
                raise CloudError("weak_password", problem)
        if db.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
            raise CloudError("email_taken", "an account with this email already exists")
        user_id = str(uuid.uuid4())
        hashed = pw_hash if pw_hash is not None else _hash_pw(password)
        db.execute(
            "INSERT INTO users(id, company_id, email, name, pw_hash, role, must_change_pw,"
            " created_at) VALUES (?,?,?,?,?,?,?,?)",
            (
                user_id,
                company_id,
                email,
                _clean(name, "name", 120),
                hashed,
                role,
                int(must_change),
                dbm.now_ms(),
            ),
        )
        return user_id

    @staticmethod
    def hash_new_password(password: str) -> str:
        return _hash_pw(password)

    def create_owner(self, email: str, name: str, password: str) -> str:
        with self._tx() as db:
            user_id = self._new_user(
                db,
                company_id=None,
                email=email,
                name=name,
                password=password,
                role="owner",
                must_change=True,
            )
            self.audit(db, "owner.created", email)
        return user_id

    def owner_exists(self) -> bool:
        return bool(self._q("SELECT 1 FROM users WHERE role = 'owner' LIMIT 1"))

    def user_row(self, user_id: str) -> sqlite3.Row | None:
        rows = self._q("SELECT * FROM users WHERE id = ?", (user_id,))
        return rows[0] if rows else None

    def lookup_login_user(self, email: str) -> sqlite3.Row | None:
        rows = self._q("SELECT * FROM users WHERE email = ?", (email.strip().lower(),))
        return rows[0] if rows else None

    @staticmethod
    def verify_login_user(user: sqlite3.Row | None, password: str) -> sqlite3.Row | None:
        if user is None:
            _verify_pw(password, DUMMY_HASH)  # same time as a real check
            return None
        if not _verify_pw(password, str(user["pw_hash"])) or not user["active"]:
            return None
        return user

    def check_login(self, email: str, password: str) -> sqlite3.Row | None:
        return self.verify_login_user(self.lookup_login_user(email), password)

    def stored_password_hash(self, user_id: str) -> str | None:
        row = self._q("SELECT pw_hash FROM users WHERE id = ?", (user_id,))
        return str(row[0]["pw_hash"]) if row else None

    @staticmethod
    def prepare_password_change(
        who: Principal, current: str, new: str, stored_hash: str | None
    ) -> str:
        if stored_hash is None:
            raise CloudError("wrong_password", "current password is wrong")
        if not who.must_change and not _verify_pw(current, stored_hash):
            # First password: the OTP sign-in is the proof, and the admin created by the
            # CRM has a random password nobody knows (D-087) — so no current password
            # is asked for while must_change is set. Rotating a known password still
            # needs the current one.
            raise CloudError("wrong_password", "current password is wrong")
        problem = password_problem(new)
        if problem:
            raise CloudError("weak_password", problem)
        return _hash_pw(new)

    def apply_password_change(self, who: Principal, new_hash: str) -> None:
        with self._tx() as db:
            db.execute(
                "UPDATE users SET pw_hash = ?, must_change_pw = 0 WHERE id = ?",
                (new_hash, who.user_id),
            )
            # Every other session of this person ends; the one that changed it stays.
            db.execute(
                "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL"
                " AND token_hash != ?",
                (dbm.now_ms(), who.user_id, who.session or ""),
            )
            self.audit(db, "user.password", who.email, company_id=who.company_id, actor=who)

    def change_password(self, who: Principal, current: str, new: str) -> None:
        stored_hash = self.stored_password_hash(who.user_id)
        new_hash = self.prepare_password_change(who, current, new, stored_hash)
        self.apply_password_change(who, new_hash)

    def open_session(
        self, user: sqlite3.Row, *, kind: str, device: dict[str, Any] | None = None
    ) -> str:
        """A 0.2.0-style session: one token (30 days for apps, 12 hours for the owner)."""
        t = dbm.now_ms()
        token = secrets.token_urlsafe(32)
        device_id: str | None = None
        company_id = user["company_id"]
        with self._tx() as db:
            if device is not None:
                device_id = self._device(db, user, device, t)
            ttl = OWNER_SESSION_HOURS * 3_600_000 if kind == "owner" else SESSION_DAYS * DAY_MS
            db.execute(
                "INSERT INTO sessions(token_hash, company_id, user_id, device_id, kind, created_at,"
                " expires_at, last_seen_at) VALUES (?,?,?,?,?,?,?,?)",
                (_token_hash(token), company_id, user["id"], device_id, kind, t, t + ttl, t),
            )
            db.execute("UPDATE users SET last_seen_at = ? WHERE id = ?", (t, user["id"]))
        return token

    def open_pair(self, user: sqlite3.Row, *, device: dict[str, Any]) -> dict[str, Any]:
        """A refresh-token session for an app (D-029): a short access token + a refresh token."""
        t = dbm.now_ms()
        access, refresh = auth.new_access(), auth.new_refresh()
        with self._tx() as db:
            device_id = self._device(db, user, device, t)
            db.execute(
                "INSERT INTO sessions(token_hash, company_id, user_id, device_id, kind, created_at,"
                " expires_at, last_seen_at, sid, refresh_hash, access_until)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (
                    _token_hash(access),
                    user["company_id"],
                    user["id"],
                    device_id,
                    "app",
                    t,
                    t + auth.REFRESH_TTL_MS,
                    t,
                    auth.new_sid(),
                    _token_hash(refresh),
                    t + auth.ACCESS_TTL_MS,
                ),
            )
            db.execute("UPDATE users SET last_seen_at = ? WHERE id = ?", (t, user["id"]))
        return _pair_out(access, refresh, t)

    def refresh(self, refresh_token: str, *, ip: str = "") -> dict[str, Any] | str:
        """Spends a refresh token for a new pair, or says why not (`signed_out` or
        `device_removed`). The token the current pair replaced may renew again as long as that
        pair was never used: its answer was lost (sleep, Wi-Fi). Any other spent token coming
        back is a copy, so the whole device session is revoked (D-029)."""
        if not refresh_token.startswith(auth.REFRESH_PREFIX) or len(refresh_token) > 200:
            return "signed_out"
        h = _token_hash(refresh_token)
        t = dbm.now_ms()
        query = (
            "SELECT s.*, u.active, d.revoked_at AS device_revoked FROM sessions s"
            " JOIN users u ON u.id = s.user_id LEFT JOIN devices d ON d.id = s.device_id"
        )
        with self._tx() as db:
            s = db.execute(f"{query} WHERE s.refresh_hash = ?", (h,)).fetchone()
            again = False
            if s is None:
                s = db.execute(
                    f"{query} WHERE s.prev_refresh_hash = ? AND s.pair_used = 0", (h,)
                ).fetchone()
                again = s is not None
            if s is None:
                return self._spent_refresh(db, h, t, ip)
            if s["device_revoked"]:
                return "device_removed"
            if s["kind"] != "app" or s["revoked_at"] or s["expires_at"] < t or not s["active"]:
                return "signed_out"
            access, new_refresh = auth.new_access(), auth.new_refresh()
            # A repeat answer replaces the unused pair; the token the app holds stays the
            # predecessor until the new pair is used.
            prev = h if again else s["refresh_hash"]
            db.execute(
                "INSERT OR REPLACE INTO spent_refresh(token_hash, company_id, sid, spent_at)"
                " VALUES (?,?,?,?)",
                (s["refresh_hash"], s["company_id"], s["sid"], t),
            )
            db.execute(
                "UPDATE sessions SET token_hash = ?, refresh_hash = ?, prev_refresh_hash = ?,"
                " pair_used = 0, access_until = ?, expires_at = ?, last_seen_at = ?"
                " WHERE token_hash = ?",
                (
                    _token_hash(access),
                    _token_hash(new_refresh),
                    prev,
                    t + auth.ACCESS_TTL_MS,
                    t + auth.REFRESH_TTL_MS,
                    t,
                    s["token_hash"],
                ),
            )
            db.execute("UPDATE users SET last_seen_at = ? WHERE id = ?", (t, s["user_id"]))
            if s["device_id"]:
                db.execute("UPDATE devices SET last_seen = ? WHERE id = ?", (t, s["device_id"]))
            db.execute("DELETE FROM spent_refresh WHERE spent_at < ?", (t - auth.SPENT_KEEP_MS,))
        return _pair_out(access, new_refresh, t)

    def _spent_refresh(self, db: sqlite3.Connection, h: str, t: int, ip: str) -> str:
        """A refresh token that is neither current nor a renewable predecessor. If it was spent
        before, someone copied it: the device session is revoked."""
        spent = db.execute(
            "SELECT sid, company_id FROM spent_refresh WHERE token_hash = ?", (h,)
        ).fetchone()
        if spent is None:
            return "signed_out"
        db.execute(
            "UPDATE sessions SET revoked_at = ? WHERE sid = ? AND revoked_at IS NULL",
            (t, spent["sid"]),
        )
        self.audit(
            db,
            "session.refresh_reused",
            "a used refresh token came back; the device session was revoked",
            company_id=spent["company_id"],
            ip=ip,
        )
        return "signed_out"

    def migrate_token(self, token: str) -> dict[str, Any] | str:
        """`/auth/migrate` with a 0.2.0 token: the first call turns its session into a pair; a
        repeat (the answer was lost) gets a fresh pair while the pair is unused (D-029)."""
        who = self.principal(token, kind="app")
        if who is not None:
            return self.migrate(who)
        if not token or len(token) > 200:
            return "signed_out"
        t = dbm.now_ms()
        with self._tx() as db:
            s = db.execute(
                "SELECT s.*, u.active, d.revoked_at AS device_revoked FROM sessions s"
                " JOIN users u ON u.id = s.user_id LEFT JOIN devices d ON d.id = s.device_id"
                " WHERE s.legacy_hash = ? AND s.pair_used = 0",
                (_token_hash(token),),
            ).fetchone()
            if s is None:
                return "signed_out"
            if s["device_revoked"]:
                return "device_removed"
            if s["kind"] != "app" or s["revoked_at"] or s["expires_at"] < t or not s["active"]:
                return "signed_out"
            access, refresh = auth.new_access(), auth.new_refresh()
            db.execute(
                "UPDATE sessions SET token_hash = ?, refresh_hash = ?, access_until = ?,"
                " last_seen_at = ? WHERE token_hash = ?",
                (
                    _token_hash(access),
                    _token_hash(refresh),
                    t + auth.ACCESS_TTL_MS,
                    t,
                    s["token_hash"],
                ),
            )
            expires = int(s["expires_at"])
        return {**_pair_out(access, refresh, t), "refresh_expires_at": expires}

    def ended_reason(self, token: str | None) -> str:
        """Why an app token no longer works: `device_removed` when its device was signed out by
        the person or an admin (the app then wipes that device's calls), else `signed_out`."""
        if not token or len(token) > 200:
            return "signed_out"
        rows = self._q(
            "SELECT d.revoked_at FROM sessions s JOIN devices d ON d.id = s.device_id"
            " WHERE s.token_hash = ?",
            (_token_hash(token),),
        )
        return "device_removed" if rows and rows[0]["revoked_at"] else "signed_out"

    def migrate(self, who: Principal) -> dict[str, Any]:
        """Turns a 0.2.0 session (one 30-day token) into a pair in place: same device, no new
        sign-in (D-029). The old token stops working."""
        if who.session is None:
            raise CloudError("signed_out", "sign in again")
        t = dbm.now_ms()
        access, refresh = auth.new_access(), auth.new_refresh()
        with self._tx() as db:
            s = db.execute(
                "SELECT sid, kind, expires_at FROM sessions WHERE token_hash = ?", (who.session,)
            ).fetchone()
            if s is None or s["kind"] != "app":
                raise CloudError("signed_out", "sign in again")
            if s["sid"]:
                raise CloudError("invalid", "this session already uses refresh tokens")
            expires = int(s["expires_at"])
            # The old token's end date stays until the first renewal, so migrating never gives a
            # 0.2.0 token more time than it had (security review L4).
            db.execute(
                "UPDATE sessions SET token_hash = ?, sid = ?, refresh_hash = ?, access_until = ?,"
                " last_seen_at = ?, legacy_hash = ?, pair_used = 0 WHERE token_hash = ?",
                (
                    _token_hash(access),
                    auth.new_sid(),
                    _token_hash(refresh),
                    t + auth.ACCESS_TTL_MS,
                    t,
                    who.session,
                    who.session,
                ),
            )
            self.audit(db, "session.migrated", who.email, company_id=who.company_id, actor=who)
        return {**_pair_out(access, refresh, t), "refresh_expires_at": expires}

    def _device(
        self, db: sqlite3.Connection, user: sqlite3.Row, device: dict[str, Any], t: int
    ) -> str:
        raw_id = str(device.get("id") or "")
        platform = str(device.get("platform") or "unknown")
        if platform not in PLATFORMS:
            platform = "unknown"
        label = _clean(device.get("label") or platform, "device label", 80)
        version = _clean(device.get("app_version") or "0", "app version", 40)
        # Device ids are per user: the same id from another user is a different device row.
        device_id = hashlib.sha256(f"{user['id']}:{raw_id or uuid.uuid4()}".encode()).hexdigest()[
            :32
        ]
        found = db.execute("SELECT revoked_at FROM devices WHERE id = ?", (device_id,)).fetchone()
        if found:
            db.execute(
                "UPDATE devices SET last_seen = ?, label = ?, app_version = ?, platform = ?,"
                " revoked_at = NULL WHERE id = ?",
                (t, label, version, platform, device_id),
            )
        else:
            db.execute(
                "INSERT INTO devices(id, company_id, user_id, platform, label, app_version,"
                " first_seen, last_seen) VALUES (?,?,?,?,?,?,?,?)",
                (device_id, user["company_id"], user["id"], platform, label, version, t, t),
            )
        return device_id

    def principal(self, token: str | None, *, kind: str) -> Principal | None:
        if not token or len(token) > 200:
            return None
        t = dbm.now_ms()
        rows = self._q(
            "SELECT s.*, u.email, u.name, u.role, u.active, u.must_change_pw,"
            " d.revoked_at AS device_revoked"
            " FROM sessions s JOIN users u ON u.id = s.user_id"
            " LEFT JOIN devices d ON d.id = s.device_id WHERE s.token_hash = ?",
            (_token_hash(token),),
        )
        if not rows:
            return None
        s = rows[0]
        if (
            s["kind"] != kind
            or s["revoked_at"]
            or s["device_revoked"]
            or s["expires_at"] < t
            or (s["access_until"] is not None and s["access_until"] < t)
            or not s["active"]
        ):
            return None
        if s["sid"] and not s["pair_used"]:
            # The pair is in use: its predecessor (or 0.2.0 token) can no longer renew (D-029).
            with self._tx() as db:
                db.execute(
                    "UPDATE sessions SET pair_used = 1, prev_refresh_hash = NULL,"
                    " legacy_hash = NULL WHERE token_hash = ?",
                    (s["token_hash"],),
                )
        if t - int(s["last_seen_at"]) > 60_000:  # at most one write a minute per session
            with self._tx() as db:
                db.execute(
                    "UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?",
                    (t, s["token_hash"]),
                )
                db.execute("UPDATE users SET last_seen_at = ? WHERE id = ?", (t, s["user_id"]))
                if s["device_id"]:
                    db.execute("UPDATE devices SET last_seen = ? WHERE id = ?", (t, s["device_id"]))
        return Principal(
            user_id=str(s["user_id"]),
            company_id=s["company_id"],
            role=str(s["role"]),
            device_id=s["device_id"],
            email=str(s["email"]),
            name=str(s["name"]),
            must_change=bool(s["must_change_pw"]),
            session=str(s["token_hash"]),
        )

    def close_session(self, token: str) -> None:
        with self._tx() as db:
            db.execute(
                "UPDATE sessions SET revoked_at = ? WHERE token_hash = ?",
                (dbm.now_ms(), _token_hash(token)),
            )

    def devices(self, who: Principal, *, all_users: bool = False) -> list[dict[str, Any]]:
        if all_users:
            who.require("admin")
            rows = self._q(
                "SELECT d.*, u.email, u.name FROM devices d JOIN users u ON u.id = d.user_id"
                " WHERE d.company_id = ? ORDER BY d.last_seen DESC",
                (who.company,),
            )
        else:
            rows = self._q(
                "SELECT d.*, u.email, u.name FROM devices d JOIN users u ON u.id = d.user_id"
                " WHERE d.company_id = ? AND d.user_id = ? ORDER BY d.last_seen DESC",
                (who.company, who.user_id),
            )
        return [self._device_out(r, who.device_id) for r in rows]

    @staticmethod
    def _device_out(r: sqlite3.Row, current: str | None = None) -> dict[str, Any]:
        os_labels = {
            "mac": "macOS",
            "windows": "Windows",
            "linux": "Linux",
            "web": "Web",
            "ios": "iOS",
            "android": "Android",
            "extension": "Browser extension",
            "unknown": "Unknown",
        }
        plat = str(r["platform"] or "unknown")
        return {
            "id": r["id"],
            "user": {"email": r["email"], "name": r["name"]},
            "platform": plat,
            "os_label": os_labels.get(plat, plat),
            "label": r["label"],
            "hostname": r["label"],
            "app_version": r["app_version"],
            "first_seen": r["first_seen"],
            "last_seen": r["last_seen"],
            "revoked": r["revoked_at"] is not None,
            "this_device": r["id"] == current,
        }

    def revoke_device(self, who: Principal, device_id: str, *, ip: str = "") -> None:
        """A user signs out one of their own devices; an admin any device of the company."""
        rows = self._q(
            "SELECT * FROM devices WHERE id = ? AND company_id = ?", (device_id, who.company)
        )
        if not rows or (rows[0]["user_id"] != who.user_id and who.role != "admin"):
            raise CloudError("not_found", "device not found")
        with self._tx() as db:
            self._revoke(db, device_id)
            self.audit(
                db, "device.revoked", rows[0]["label"], company_id=who.company, actor=who, ip=ip
            )

    @staticmethod
    def _revoke(db: sqlite3.Connection, device_id: str) -> None:
        t = dbm.now_ms()
        db.execute("UPDATE devices SET revoked_at = ? WHERE id = ?", (t, device_id))
        db.execute(
            "UPDATE sessions SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL",
            (t, device_id),
        )

    def team(self, who: Principal) -> list[dict[str, Any]]:
        who.require("admin", "manager")
        rows = self._q(
            "SELECT id, email, name, role, active, created_at, last_seen_at FROM users"
            " WHERE company_id = ? ORDER BY created_at",
            (who.company,),
        )
        return [
            dict(r) | {"active": bool(r["active"]), "last_active_at": r["last_seen_at"]}
            for r in rows
        ]

    def prepare_invite(self, who: Principal, email: str, name: str, role: str) -> str:
        who.require("admin")
        if role not in ROLES:
            raise CloudError("invalid", "role must be admin, manager or agent")
        seats = self._q("SELECT seats FROM companies WHERE id = ?", (who.company,))
        used = self._q(
            "SELECT COUNT(*) FROM users WHERE company_id = ? AND active = 1", (who.company,)
        )[0][0]
        if not seats or int(used) >= int(seats[0]["seats"]):
            limit = int(seats[0]["seats"]) if seats else 0
            raise CloudError("no_seats", f"all {limit} seats are used; ask for more seats")
        clean_email = _clean(email, "email", 254).lower()
        if not EMAIL.match(clean_email):
            raise CloudError("invalid", "enter a valid email address")
        _clean(name, "name", 120)
        if self._q("SELECT 1 FROM users WHERE email = ?", (clean_email,)):
            raise CloudError("email_taken", "an account with this email already exists")
        return new_temporary_password()

    def invite(
        self,
        who: Principal,
        email: str,
        name: str,
        role: str,
        *,
        ip: str = "",
        password: str | None = None,
        pw_hash: str | None = None,
    ) -> tuple[str, str]:
        """Creates a user with a one-time password the admin passes on. Returns (id, password)."""
        if password is None:
            password = self.prepare_invite(who, email, name, role)
        else:
            who.require("admin")
            if role not in ROLES:
                raise CloudError("invalid", "role must be admin, manager or agent")
        if pw_hash is None:
            problem = password_problem(password)
            if problem:
                raise CloudError("weak_password", problem)
            pw_hash = _hash_pw(password)
        with self._tx() as db:
            self._check_seat(db, who.company)
            user_id = self._new_user(
                db,
                company_id=who.company,
                email=email,
                name=name,
                password=password,
                pw_hash=pw_hash,
                role=role,
                must_change=True,
            )
            self.audit(
                db, "user.invited", f"{email} as {role}", company_id=who.company, actor=who, ip=ip
            )
        return user_id, password

    @staticmethod
    def _check_seat(db: sqlite3.Connection, company_id: str) -> None:
        """Inside the write transaction, so parallel invites cannot overshoot the limit."""
        seats = db.execute("SELECT seats FROM companies WHERE id = ?", (company_id,)).fetchone()
        used = db.execute(
            "SELECT COUNT(*) FROM users WHERE company_id = ? AND active = 1", (company_id,)
        ).fetchone()[0]
        if seats is None or used >= int(seats[0]):
            limit = seats[0] if seats else 0
            raise CloudError("no_seats", f"all {limit} seats are used; ask for more seats")

    def set_member(
        self, who: Principal, user_id: str, data: dict[str, Any], *, ip: str = ""
    ) -> None:
        who.require("admin")
        rows = self._q(
            "SELECT * FROM users WHERE id = ? AND company_id = ?", (user_id, who.company)
        )
        if not rows:
            raise CloudError("not_found", "user not found")
        if user_id == who.user_id:
            raise CloudError("invalid", "you cannot change your own role or access")
        role = data.get("role", rows[0]["role"])
        active = data.get("active", bool(rows[0]["active"]))
        if role not in ROLES or not isinstance(active, bool):
            raise CloudError("invalid", "bad role or active flag")
        with self._tx() as db:
            if rows[0]["role"] == "admin" and rows[0]["active"] and (role != "admin" or not active):
                other_admins = db.execute(
                    "SELECT COUNT(*) FROM users WHERE company_id = ? AND role = 'admin'"
                    " AND active = 1 AND id != ?",
                    (who.company, user_id),
                ).fetchone()[0]
                if other_admins < 1:
                    raise CloudError("invalid", "at least one active admin is required")
            if active and not rows[0]["active"]:
                self._check_seat(db, who.company)  # re-enabling takes a seat again
            db.execute(
                "UPDATE users SET role = ?, active = ? WHERE id = ?", (role, int(active), user_id)
            )
            if not active:
                db.execute(
                    "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
                    (dbm.now_ms(), user_id),
                )
            self.audit(
                db,
                "user.changed",
                f"{rows[0]['email']}: role={role} active={active}",
                company_id=who.company,
                actor=who,
                ip=ip,
            )

    def owner_reset_password(self, owner: Principal, user_id: str, *, ip: str = "") -> str:
        rows = self._q("SELECT * FROM users WHERE id = ? AND role != 'owner'", (user_id,))
        if not rows:
            raise CloudError("not_found", "user not found")
        password = new_temporary_password()
        with self._tx() as db:
            db.execute(
                "UPDATE users SET pw_hash = ?, must_change_pw = 1 WHERE id = ?",
                (hash_password(password), user_id),
            )
            db.execute(
                "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
                (dbm.now_ms(), user_id),
            )
            self.audit(
                db,
                "owner.password.reset",
                rows[0]["email"],
                company_id=rows[0]["company_id"],
                actor=owner,
                ip=ip,
            )
        return password

    def owner_set_user_active(
        self, owner: Principal, user_id: str, active: bool, *, ip: str = ""
    ) -> None:
        rows = self._q("SELECT * FROM users WHERE id = ? AND role != 'owner'", (user_id,))
        if not rows:
            raise CloudError("not_found", "user not found")
        with self._tx() as db:
            db.execute("UPDATE users SET active = ? WHERE id = ?", (int(active), user_id))
            if not active:
                db.execute(
                    "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
                    (dbm.now_ms(), user_id),
                )
            self.audit(
                db,
                "owner.user." + ("enabled" if active else "disabled"),
                rows[0]["email"],
                company_id=rows[0]["company_id"],
                actor=owner,
                ip=ip,
            )

    def owner_revoke_device(self, owner: Principal, device_id: str, *, ip: str = "") -> None:
        rows = self._q("SELECT * FROM devices WHERE id = ?", (device_id,))
        if not rows:
            raise CloudError("not_found", "device not found")
        with self._tx() as db:
            self._revoke(db, device_id)
            self.audit(
                db,
                "owner.device.revoked",
                rows[0]["label"],
                company_id=rows[0]["company_id"],
                actor=owner,
                ip=ip,
            )

    def reset_request(self, email: str, *, ip: str = "") -> tuple[str, sqlite3.Row] | None:
        """A single-use token for an active app user, or None (unknown, owner, inactive): the
        route answers the same either way. Earlier unused tokens of that person stop working."""
        rows = self._q(
            "SELECT * FROM users WHERE email = ? AND active = 1 AND role != 'owner'",
            (email.strip().lower(),),
        )
        if not rows:
            return None
        user = rows[0]
        token = secrets.token_urlsafe(32)
        t = dbm.now_ms()
        with self._tx() as db:
            db.execute("DELETE FROM password_resets WHERE expires_at < ?", (t - DAY_MS,))
            db.execute(
                "UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL",
                (t, user["id"]),
            )
            db.execute(
                "INSERT INTO password_resets(token_hash, company_id, user_id, created_at,"
                " expires_at) VALUES (?,?,?,?,?)",
                (_token_hash(token), user["company_id"], user["id"], t, t + RESET_TTL_MS),
            )
            db.execute(
                "INSERT INTO audit(at, company_id, actor_id, action, detail, ip)"
                " VALUES (?,?,?,?,?,?)",
                (t, user["company_id"], user["id"], "user.reset.requested", "", ip),
            )
        return token, user

    def reset_confirm(self, token: str, new: str, *, ip: str = "") -> None:
        """Spends the token, sets the password and ends every session (and so every refresh
        token) of that person (D-029): whoever had the old password is signed out."""
        if not token or len(token) > 100:
            raise CloudError("reset_invalid", "this reset link is not valid; ask for a new one")
        problem = password_problem(new)
        if problem:
            raise CloudError("weak_password", problem)
        h, t = _token_hash(token), dbm.now_ms()
        with self._tx() as db:
            row = db.execute(
                "SELECT r.*, u.email FROM password_resets r JOIN users u ON u.id = r.user_id"
                " WHERE r.token_hash = ? AND r.used_at IS NULL AND r.expires_at >= ?"
                " AND u.active = 1",
                (h, t),
            ).fetchone()
            if row is None:
                raise CloudError("reset_invalid", "this reset link is not valid; ask for a new one")
            db.execute("UPDATE password_resets SET used_at = ? WHERE token_hash = ?", (t, h))
            db.execute(
                "UPDATE users SET pw_hash = ?, must_change_pw = 0 WHERE id = ?",
                (hash_password(new), row["user_id"]),
            )
            db.execute(
                "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
                (t, row["user_id"]),
            )
            db.execute(
                "INSERT INTO audit(at, company_id, actor_id, action, detail, ip)"
                " VALUES (?,?,?,?,?,?)",
                (t, row["company_id"], row["user_id"], "user.reset.done", str(row["email"]), ip),
            )

    def request_otp(self, email: str, purpose: str, *, ip: str = "") -> str | None:
        """Mints a 6-digit code for an active app user, or None (unknown, owner, inactive).
        The code itself is returned so the caller can email it; only its hash is stored.
        An earlier unused code for the same address and purpose stops working."""
        if purpose not in OTP_PURPOSES:
            raise CloudError("invalid", "unknown OTP purpose")
        rows = self._q(
            "SELECT * FROM users WHERE email = ? AND active = 1 AND role != 'owner'",
            (email.strip().lower(),),
        )
        if not rows:
            return None
        user = rows[0]
        code = f"{secrets.randbelow(900_000) + 100_000:06d}"
        t = dbm.now_ms()
        with self._tx() as db:
            db.execute(
                "INSERT OR REPLACE INTO otp_codes(email, purpose, code_hash, created_at,"
                " expires_at, attempts, used_at) VALUES (?,?,?,?,?,0,NULL)",
                (email.strip().lower(), purpose, _token_hash(code), t, t + OTP_TTL_MS),
            )
            db.execute(
                "INSERT INTO audit(at, company_id, actor_id, action, detail, ip)"
                " VALUES (?,?,?,?,?,?)",
                (t, user["company_id"], user["id"], f"user.otp.{purpose}.requested", "", ip),
            )
        return code

    def verify_otp(self, email: str, code: str, purpose: str, *, ip: str = "") -> sqlite3.Row:
        """Spends a code and returns the user, or raises otp_invalid / otp_expired. Guessing
        costs: after OTP_MAX_ATTEMPTS wrong tries the code is spent."""
        if purpose not in OTP_PURPOSES:
            raise CloudError("invalid", "unknown OTP purpose")
        email = email.strip().lower()
        if not code or len(code) > 10:
            raise CloudError("otp_invalid", "that code is not valid; ask for a new one")
        t = dbm.now_ms()
        # The bookkeeping UPDATEs (spend the code, count the guess) must COMMIT even
        # when the call fails: _tx rolls back on any exception, so a raise inside the
        # block would undo the UPDATE that just ran. Capture the outcome and raise
        # after the block, once the transaction has committed.
        error: CloudError | None = None
        user_id = ""
        with self._tx() as db:
            row = db.execute(
                "SELECT o.*, u.* FROM otp_codes o JOIN users u ON u.email = o.email"
                " WHERE o.email = ? AND o.purpose = ? AND o.used_at IS NULL",
                (email, purpose),
            ).fetchone()
            if row is None:
                error = CloudError("otp_invalid", "that code is not valid; ask for a new one")
            elif int(row["expires_at"]) < t:
                db.execute(
                    "UPDATE otp_codes SET used_at = ? WHERE email = ? AND purpose = ?",
                    (t, email, purpose),
                )
                error = CloudError("otp_expired", "that code expired; ask for a new one")
            elif int(row["attempts"]) >= OTP_MAX_ATTEMPTS:
                db.execute(
                    "UPDATE otp_codes SET used_at = ? WHERE email = ? AND purpose = ?",
                    (t, email, purpose),
                )
                error = CloudError("otp_invalid", "too many tries; ask for a new one")
            elif not hmac.compare_digest(_token_hash(code), str(row["code_hash"])):
                db.execute(
                    "UPDATE otp_codes SET attempts = attempts + 1 WHERE email = ? AND purpose = ?",
                    (email, purpose),
                )
                error = CloudError("otp_invalid", "that code is not valid; ask for a new one")
            else:
                db.execute(
                    "UPDATE otp_codes SET used_at = ? WHERE email = ? AND purpose = ?",
                    (t, email, purpose),
                )
                db.execute(
                    "INSERT INTO audit(at, company_id, actor_id, action, detail, ip)"
                    " VALUES (?,?,?,?,?,?)",
                    (t, row["company_id"], row["id"], f"user.otp.{purpose}.verified", "", ip),
                )
                user_id = str(row["id"])
        if error is not None:
            raise error
        # Read after the commit: _q takes the store lock, which _tx already holds inside.
        user = self._q("SELECT * FROM users WHERE id = ?", (user_id,))[0]
        if not user["active"]:
            raise CloudError("otp_invalid", "that code is not valid; ask for a new one")
        return user
