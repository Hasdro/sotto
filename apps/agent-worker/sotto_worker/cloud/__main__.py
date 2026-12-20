"""`python -m sotto_worker.cloud`: the management server (D-022).

serve           run the server (SOTTO_SECRET_KEY, SOTTO_DATA_DIR, SOTTO_PUBLIC_ORIGIN)
create-owner    create the platform owner account; the one-time password goes to a 0600 file
backup          copy the database to SOTTO_DATA_DIR/backups/, keeping the newest 14
email-setup     the mailbox that sends manager emails; asks for the password without showing it
email-test      send one test email through that mailbox
add-examples    add the starter playbook example answers to one named company
add-verticals   upsert seed verticals (and companion playbook, if present) for one company
rename-company  rename a company's display name in place (preserving id, users and data)
benchmark       record a model's replay result for one stage (R6 guard in Model routing, T-079)
"""

from __future__ import annotations

import argparse
import os
import re
import secrets
import sys
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path

from sotto_worker.cloud import db as dbm
from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.db import CloudError, _clean
from sotto_worker.cloud.mail import EMAIL, load_mailer, save_mail_config
from sotto_worker.cloud.passwords import new_temporary_password
from sotto_worker.cloud.recordings import Recordings
from sotto_worker.cloud.store import CloudStore
from sotto_worker.outbox import EmailMessage
from sotto_worker.runtime import REPO_ROOT, SEED
from sotto_worker.server.vault import MIN_SECRET_CHARS, Vault

DEFAULT_DATA = REPO_ROOT / ".sotto-data" / "cloud"
KEEP_BACKUPS = 14


def data_dir(env: Mapping[str, str]) -> Path:
    path = Path(env.get("SOTTO_DATA_DIR") or DEFAULT_DATA)
    path.mkdir(parents=True, exist_ok=True)
    return path


def vault(env: Mapping[str, str]) -> Vault:
    return Vault(secret(env, data_dir(env)))


def email_setup(
    env: Mapping[str, str], ask: Callable[[str], str], ask_secret: Callable[[str], str]
) -> Path:
    """Asks for the mailbox (host, port, login, From) and its password; stores them encrypted."""
    host = ask("Mail server [smtp.hostinger.com]: ").strip() or "smtp.hostinger.com"
    port = int(ask("Port, 465 (SSL) or 587 (STARTTLS) [465]: ").strip() or "465")
    user = ask("Mailbox login, e.g. sotto@agncompu.com: ").strip()
    sender = ask(f"From [Sotto <{user}>]: ").strip() or f"Sotto <{user}>"
    password = ask_secret("Mailbox password (not shown): ")
    if not EMAIL.match(user) or not password or port not in (465, 587):
        raise SystemExit(
            "a mailbox login (an email address), a password and port 465 or 587 please"
        )
    path = data_dir(env) / "email.json"
    save_mail_config(
        path,
        vault(env),
        {"host": host, "port": port, "user": user, "password": password, "from": sender},
    )
    return path


def secret(env: Mapping[str, str], data: Path) -> str:
    value = env.get("SOTTO_SECRET_KEY")
    if value:
        return value
    path = data / "secret.key"  # local runs only; production sets SOTTO_SECRET_KEY
    if not path.exists():
        path.write_text(secrets.token_urlsafe(48))
        path.chmod(0o600)
    return path.read_text().strip()


def open_store(env: Mapping[str, str]) -> CloudStore:
    data = data_dir(env)
    key = secret(env, data)
    if len(key) < MIN_SECRET_CHARS:
        raise SystemExit(f"SOTTO_SECRET_KEY must be at least {MIN_SECRET_CHARS} characters")
    return CloudStore(data / "cloud.db", Vault(key))


def backup(env: Mapping[str, str]) -> Path:
    store = open_store(env)
    folder = data_dir(env) / "backups"
    folder.mkdir(exist_ok=True)
    target = folder / time.strftime("cloud-%Y%m%d-%H%M%S.db")
    store.backup(target)
    target.chmod(0o600)
    for old in sorted(folder.glob("cloud-*.db"))[:-KEEP_BACKUPS]:
        old.unlink()
    return target


@dataclass(frozen=True)
class RenameResult:
    company_id: str
    previous_name: str
    name: str
    changed: bool


def rename_company(store: CloudStore, from_name: str, to_name: str) -> RenameResult:
    """Renames one company's display name in place; preserves id and all company rows.
    Idempotent when already renamed. Refuses collisions, missing or ambiguous names."""
    src = _clean(from_name, "source company name", 120)
    dst = _clean(to_name, "company name", 120)
    with store._tx() as db:
        src_rows = db.execute(
            "SELECT id, name FROM companies WHERE lower(name) = lower(?)", (src,)
        ).fetchall()
        dst_rows = db.execute(
            "SELECT id, name FROM companies WHERE lower(name) = lower(?)", (dst,)
        ).fetchall()
        if len(src_rows) > 1:
            raise CloudError("ambiguous", f"multiple companies named {src!r}")
        if len(src_rows) == 1:
            cid, old_name = str(src_rows[0]["id"]), str(src_rows[0]["name"])
            if any(str(r["id"]) != cid for r in dst_rows):
                raise CloudError("conflict", f"company {dst!r} already exists")
            if old_name == dst:
                return RenameResult(
                    company_id=cid, previous_name=old_name, name=old_name, changed=False
                )
            db.execute(
                "UPDATE companies SET name = ?, updated_at = ? WHERE id = ?",
                (dst, dbm.now_ms(), cid),
            )
            store.audit(
                db,
                "company.renamed",
                f"{old_name} -> {dst}",
                company_id=cid,
                setting_key="name",
                previous_value=old_name,
                new_value=dst,
            )
            return RenameResult(company_id=cid, previous_name=old_name, name=dst, changed=True)
        if len(dst_rows) == 1:
            cid, existing_name = str(dst_rows[0]["id"]), str(dst_rows[0]["name"])
            return RenameResult(
                company_id=cid, previous_name=existing_name, name=existing_name, changed=False
            )
        raise CloudError("not_found", f"no single company named {src!r}")


def rename_company_cmd(env: Mapping[str, str], from_name: str, to_name: str) -> int:
    """CLI wrapper around `rename_company`: prints result or refusal and returns exit code."""
    store = open_store(env)
    try:
        res = rename_company(store, from_name, to_name)
    except CloudError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    finally:
        store.close()
    if res.changed:
        print(f"renamed {res.previous_name!r} to {res.name!r} ({res.company_id})")
    else:
        print(f"no change: company is already named {res.name!r} ({res.company_id})")
    return 0


def add_verticals_cmd(env: Mapping[str, str], company: str, seed_dir: Path | None = None) -> int:
    """D-158: adds (or updates, by name) the seed verticals of one named company, plus its
    companion playbook seed if `<slug>-playbook.yaml` exists. Only a company with its own file
    in `seed/verticals/` gets any; a re-run never duplicates."""
    import yaml

    from sotto_worker.cloud.verticals import VerticalsStore

    store = open_store(env)
    try:
        company_id = store.company_by_name(company)
        if company_id is None:
            print(f"no single company named {company!r}", file=sys.stderr)
            return 1
        slug = re.sub(r"\s+", "-", company.strip().lower())
        # Company names come from self-signup (D-068): only a plain slug may name a seed file.
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", slug):
            print(f"no seed verticals for {company!r}", file=sys.stderr)
            return 1
        base_dir = seed_dir or SEED / "verticals"
        path = base_dir / f"{slug}.yaml"
        if not path.exists():
            print(f"no seed verticals for {company!r} ({path.name})", file=sys.stderr)
            return 1
        items = yaml.safe_load(path.read_text(encoding="utf-8")) or []
        out = VerticalsStore(store).upsert_seed(company_id, items)
        playbook_path = base_dir / f"{slug}-playbook.yaml"
        if playbook_path.exists():
            playbook_items = yaml.safe_load(playbook_path.read_text(encoding="utf-8")) or []
            pb = store.repos.playbook.upsert_seed(company_id, playbook_items)
            print(
                f"{out['added']} verticals added, {out['updated']} updated;"
                f" {pb['added']} playbook entries added, {pb['updated']} updated for {company}"
            )
        else:
            print(f"{out['added']} verticals added, {out['updated']} updated for {company}")
        return 0
    finally:
        store.close()


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="sotto-cloud")
    sub = p.add_subparsers(dest="cmd", required=True)
    serve = sub.add_parser("serve")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8788)
    serve.add_argument("--static", type=Path, default=REPO_ROOT / "apps" / "app" / "dist")
    owner = sub.add_parser("create-owner")
    owner.add_argument("--email", required=True)
    owner.add_argument("--name", default="Owner")
    owner.add_argument("--password-file", type=Path, required=True)
    sub.add_parser("backup")
    sub.add_parser("email-setup")
    test = sub.add_parser("email-test")
    test.add_argument("--to", required=True)
    examples = sub.add_parser("add-examples")
    examples.add_argument(
        "--company", required=True, help='the company\'s name, e.g. "AGN IT Services"'
    )
    add_verticals = sub.add_parser("add-verticals")
    add_verticals.add_argument(
        "--company", required=True, help='the company\'s name, e.g. "AGN IT Services"'
    )
    rename = sub.add_parser("rename-company")
    rename.add_argument(
        "--from",
        dest="from_name",
        required=True,
        help="current company display name (case-insensitive)",
    )
    rename.add_argument(
        "--to",
        dest="to_name",
        required=True,
        help='new company display name, e.g. "AGN IT Services"',
    )
    bench = sub.add_parser("benchmark")
    bench.add_argument("--provider", required=True, help="catalog vendor id, e.g. groq")
    bench.add_argument("--model", required=True)
    bench.add_argument("--stage", required=True, help="e.g. suggest")
    bench.add_argument("--p50", type=int, required=True)
    bench.add_argument("--p95", type=int, required=True)
    bench.add_argument("--samples", type=int, required=True)
    bench.add_argument("--source", default="replay-live")
    args = p.parse_args(argv)
    env = os.environ

    if args.cmd == "benchmark":
        from sotto_worker.cloud.owner.platform import record_benchmark

        seed = Seed.load()
        if args.provider not in seed.catalog.providers or args.stage not in seed.catalog.stages:
            print("unknown vendor or stage", file=sys.stderr)
            return 1
        result = record_benchmark(
            open_store(env),
            provider_id=args.provider,
            model=args.model,
            stage=args.stage,
            p50_ms=args.p50,
            p95_ms=args.p95,
            samples=args.samples,
            source=args.source,
        )
        print(f"{'meets' if result['ok'] else 'MISSES'} R1: p95 {args.p95} ms on {args.stage}")
        return 0

    if args.cmd == "email-setup":
        import getpass

        path = email_setup(env, input, getpass.getpass)
        print(f"saved, encrypted, in {path}; restart the server: systemctl restart sotto-cloud")
        return 0
    if args.cmd == "email-test":
        mailer = load_mailer(data_dir(env) / "email.json", vault(env))
        if mailer is None:
            print("run email-setup first", file=sys.stderr)
            return 1
        import asyncio

        asyncio.run(
            mailer.send(
                EmailMessage(to=args.to, subject="Sotto test email", text="Manager emails work."),
                idempotency_key=f"test-{secrets.token_hex(6)}",
            )
        )
        print(f"sent to {args.to}")
        return 0
    if args.cmd == "backup":
        print(f"backup written: {backup(env)}")
        return 0
    if args.cmd == "add-examples":
        store = open_store(env)
        company_id = store.company_by_name(args.company)
        if company_id is None:
            print(f"no single company named {args.company!r}", file=sys.stderr)
            return 1
        n = store.add_examples(company_id, Seed.load().examples)
        print(f"{n} example answers added to {args.company}")
        return 0
    if args.cmd == "add-verticals":
        return add_verticals_cmd(env, args.company)
    if args.cmd == "rename-company":
        return rename_company_cmd(env, args.from_name, args.to_name)
    if args.cmd == "create-owner":
        store = open_store(env)
        if store.owner_exists():
            print("an owner account already exists", file=sys.stderr)
            return 1
        password = new_temporary_password()
        store.create_owner(args.email, args.name, password)
        args.password_file.write_text(f"email: {args.email}\npassword: {password}\n")
        args.password_file.chmod(0o600)
        print(f"owner created; one-time password written to {args.password_file}")
        return 0

    origin = env.get("SOTTO_PUBLIC_ORIGIN")
    if args.host not in ("127.0.0.1", "localhost") and not (origin or "").startswith("https://"):
        print("SOTTO_PUBLIC_ORIGIN (https://…) is required off localhost", file=sys.stderr)
        return 2
    store = open_store(env)
    static = args.static if args.static.exists() else None
    trusted_raw = env.get("SOTTO_TRUSTED_PROXY", "127.0.0.1,::1")
    trusted_proxies = tuple(entry.strip() for entry in trusted_raw.split(",") if entry.strip())
    cors_raw = env.get("SOTTO_CORS_ORIGINS", "")
    allowed_origins = tuple(
        dict.fromkeys(
            [
                *([origin.rstrip("/")] if origin else []),
                *(o.strip().rstrip("/") for o in cors_raw.split(",") if o.strip()),
                "app://sotto",
            ]
        )
    )
    csp_extra = tuple(e for e in env.get("SOTTO_CSP_CONNECT_EXTRA", "").split() if e)
    config = CloudConfig(
        public_origin=origin,
        allowed_origins=allowed_origins,
        csp_connect_extra=csp_extra,
        owner_origin=env.get("SOTTO_OWNER_ORIGIN") or None,
        static_dir=static,
        secure_cookies=bool(origin and origin.startswith("https://")),
        log=lambda s: print(s, flush=True),
        recordings=Recordings(data_dir(env) / "recordings"),
        mailer=load_mailer(data_dir(env) / "email.json", Vault(secret(env, data_dir(env)))),
        run_scheduler=True,  # T-081: one in-process runner (follow-up steps, weekly jobs)
        trusted_proxies=trusted_proxies,
    )
    app = create_cloud_app(config, store, Seed.load())
    import uvicorn

    print(f"Sotto cloud on http://{args.host}:{args.port}  (owner: /owner)", flush=True)
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        log_level="warning",
        proxy_headers=True,
        forwarded_allow_ips=trusted_raw,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
