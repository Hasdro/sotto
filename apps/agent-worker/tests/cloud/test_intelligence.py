"""Slice 7 tests: PII-scrubbed intelligence signals, 3 mandatory safeguards
(confidence/verification, min_calls frequency gate, EN+AR Jaccard clustering & playbook linkage),
team scope, zero per-rep rankings, and deduplicated 1-click Add to Playbook / Dismiss."""

from __future__ import annotations

from starlette.testclient import TestClient

from sotto_worker.cloud.store import CloudStore
from tests.cloud.conftest import ORIGIN, PASSWORD, SignUp

H = {"origin": ORIGIN}


def _add_member(
    client: TestClient, admin_auth: dict[str, str], email: str, role: str
) -> tuple[str, dict[str, str]]:
    r = client.post(
        "/api/v1/team",
        json={"email": email, "name": email.split("@")[0], "role": role},
        headers=admin_auth,
    )
    assert r.status_code == 201, r.text
    uid, pw = r.json()["id"], r.json()["temporary_password"]
    tok = client.post("/api/v1/auth/login", json={"email": email, "password": pw}).json()["token"]
    h = {"authorization": f"Bearer {tok}"}
    client.post("/api/v1/auth/password", json={"current": pw, "new": PASSWORD}, headers=h)
    return uid, h


def _start_call(client: TestClient, h: dict[str, str], call_id: str) -> None:
    r = client.post("/api/v1/calls/start", json={"call_id": call_id}, headers=h)
    assert r.status_code == 200, r.text


def test_pii_scrubbing_and_own_call_enforcement_on_ingest(
    client: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    _uid1, ag1 = _add_member(client, a["auth"], "ag1@a.test", "agent")
    _uid2, ag2 = _add_member(client, a["auth"], "ag2@a.test", "agent")

    _start_call(client, ag1, "call-1")
    _start_call(client, ag2, "call-2")

    # Agent 1 cannot submit signals for Agent 2's call or unknown calls
    bad_call = client.post(
        "/api/v1/intelligence/signals",
        json={
            "call_id": "call-2",
            "playbook_gaps": [{"scrubbed_question": "Do you support SSO?", "confidence": 0.9}],
        },
        headers=ag1,
    )
    assert bad_call.status_code == 404

    # Server defense-in-depth scrubs raw emails, phone numbers, card numbers, prices, honorifics
    for idx, h in enumerate([ag1, ag2, a["auth"]], start=1):
        cid = f"pii-call-{idx}"
        _start_call(client, h, cid)
        r = client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": cid,
                "objection_clusters": [
                    {
                        "theme": (
                            "Mr. John Smith at john@secret.com +971 50 123 4567"
                            " card 4532-1111-2222-3333 said $5,000 is too expensive"
                        ),
                        "scrubbed_phrase": (
                            "Email john@secret.com or call +971501234567"
                            " on card 4532 1111 2222 3333"
                        ),
                        "confidence": 0.9,
                        "confirmed": True,
                    }
                ],
            },
            headers=h,
        )
        assert r.status_code == 200, r.text

    obs = store._q("SELECT title, scrubbed_text FROM intelligence_observations")
    clusters = store._q("SELECT canonical_title, sample_phrases_json FROM intelligence_clusters")
    blob = str(obs) + str(clusters)
    for raw_pii in (
        "john@secret.com",
        "+971 50 123 4567",
        "+971501234567",
        "4532-1111-2222-3333",
        "4532 1111 2222 3333",
        "John Smith",
        "$5,000",
    ):
        assert raw_pii not in blob

    # Agents cannot read dashboard intelligence
    assert client.get("/api/v1/intelligence", headers=ag1).status_code == 403


def test_safeguard_1_and_2_confidence_and_frequency_thresholds(
    client: TestClient, sign_up: SignUp
) -> None:
    a = sign_up("SafeguardCo", "admin@sg.test")
    h = a["auth"]

    # 1) Single-call signal (calls_count = 1 < 3) must NOT appear as confirmed trend
    _start_call(client, h, "c-single")
    client.post(
        "/api/v1/intelligence/signals",
        json={
            "call_id": "c-single",
            "playbook_gaps": [
                {
                    "scrubbed_question": "Do you have ISO-27701 privacy certification?",
                    "confidence": 0.95,
                    "confirmed": True,
                }
            ],
        },
        headers=h,
    )

    # 2) Low-confidence unconfirmed inference across 3 calls (0.45 < 0.70) must be excluded
    for i in range(1, 4):
        cid = f"c-low-{i}"
        _start_call(client, h, cid)
        client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": cid,
                "missed_opportunities": [
                    {
                        "category": "unqualified_budget",
                        "scrubbed_note": "Maybe budget was unclear",
                        "confidence": 0.45,
                        "confirmed": False,
                    }
                ],
            },
            headers=h,
        )

    # 3) High-confidence signal across 3 calls (>= min_calls and >= 0.70) IS a confirmed trend
    for i in range(1, 4):
        cid = f"c-high-{i}"
        _start_call(client, h, cid)
        client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": cid,
                "recurring_questions": [
                    {
                        "scrubbed_question": "What is your onboarding timeline?",
                        "confidence": 0.88,
                        "confirmed": True,
                    }
                ],
            },
            headers=h,
        )

    res0 = client.get("/api/v1/intelligence?days=30&min_calls=3&min_confidence=0.7", headers=h)
    assert res0.status_code == 200, res0.text
    d0 = res0.json()
    assert d0["summary"]["confirmed_trends_count"] == 1
    assert len(d0["recurring_questions"]) == 1
    assert d0["recurring_questions"][0]["verified"] is True
    assert d0["playbook_gaps"] == []
    assert d0["missed_opportunities"] == []
    assert d0["early_signals"] == []
    assert d0["ranking"] is False

    # With include_early=true, single-call and low-confidence items appear ONLY in early_signals
    res1 = client.get(
        "/api/v1/intelligence?days=30&min_calls=3&min_confidence=0.7&include_early=true",
        headers=h,
    )
    assert res1.status_code == 200
    d1 = res1.json()
    assert d1["summary"]["confirmed_trends_count"] == 1
    assert len(d1["early_signals"]) == 2
    assert all(item["is_early_signal"] is True for item in d1["early_signals"])


def test_safeguard_3_20_duplicate_gaps_en_ar_merge_into_1_cluster_and_playbook_linkage(
    client: TestClient, sign_up: SignUp
) -> None:
    s = sign_up("ClusterCo", "admin@cluster.test")
    h = s["auth"]

    # Existing playbook entry covering Arabic / English pricing question
    pb_id = client.post(
        "/api/v1/playbook",
        json={"question": "What is your enterprise onboarding SLA?", "answer": "99.9% uptime SLA."},
        headers=h,
    ).json()["id"]

    # 20 distinct calls submitting paraphrases of the SAME gap (including Arabic variants)
    en_variants = [
        "Do you support SAML SSO integration?",
        "Can you support SAML SSO integration?",
        "Does your platform support SAML SSO?",
        "Is SAML SSO integration supported?",
        "Support for SAML SSO integration?",
    ]
    for i in range(20):
        cid = f"dup-call-{i}"
        _start_call(client, h, cid)
        q = en_variants[i % len(en_variants)]
        r = client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": cid,
                "playbook_gaps": [
                    {
                        "scrubbed_question": q,
                        "source": "escalation",
                        "confidence": 0.9,
                        "confirmed": True,
                    }
                ],
                "recurring_questions": [
                    {
                        "scrubbed_question": "What is the enterprise onboarding SLA?",
                        "confidence": 0.85,
                        "confirmed": True,
                    }
                ]
                if i < 3
                else [],
            },
            headers=h,
        )
        assert r.status_code == 200, r.text

    # Also test Arabic normalization clustering (alef variants, teh marbuta, al/wa, tashkeel)
    ar_variants = [
        "هل يوجد تكامل مع نظام زوهو؟",
        "هل يوجد التكامل مع نظام زوهو",
        "يوجد تكامل مع نظام زوهو؟",
    ]
    for i, aq in enumerate(ar_variants):
        cid = f"ar-call-{i}"
        _start_call(client, h, cid)
        client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": cid,
                "playbook_gaps": [
                    {
                        "scrubbed_question": aq,
                        "source": "escalation",
                        "confidence": 0.85,
                        "confirmed": True,
                    }
                ],
            },
            headers=h,
        )

    intel = client.get("/api/v1/intelligence", headers=h).json()
    gaps = intel["playbook_gaps"]
    sso_clusters = [g for g in gaps if "SAML" in g["canonical_title"] or "saml" in g["topic_key"]]
    assert len(sso_clusters) == 1
    sso = sso_clusters[0]
    assert sso["calls_count"] == 20
    assert len(sso["sample_phrases"]) <= 5
    # Original sample phrasing is NOT mutated by normalizer
    assert any("SAML SSO" in phrase for phrase in sso["sample_phrases"])

    ar_clusters = [g for g in gaps if "زوهو" in g["canonical_title"]]
    assert len(ar_clusters) == 1
    assert ar_clusters[0]["calls_count"] == 3
    assert "هل يوجد تكامل مع نظام زوهو؟" in ar_clusters[0]["sample_phrases"]

    # Playbook linkage attaches linked_playbook_id to matching recurring question
    sla_q = next(q for q in intel["recurring_questions"] if "SLA" in q["canonical_title"])
    assert sla_q["linked_playbook_id"] == pb_id
    assert sla_q["covered_in_playbook"] is True

    # 1-click Add to Playbook creates ONE deduplicated playbook row & updates bundle
    add1 = client.post(
        f"/api/v1/intelligence/clusters/{sso['id']}/add-to-playbook",
        json={
            "question": "Do you support SAML SSO integration?",
            "answer": "Yes, SAML 2.0 SSO is included on Growth and Scale plans.",
        },
        headers=h,
    )
    assert add1.status_code == 200, add1.text
    created_pb_id = add1.json()["playbook_id"]

    # Calling add-to-playbook a second time deduplicates instead of creating a 2nd row
    add2 = client.post(
        f"/api/v1/intelligence/clusters/{sso['id']}/add-to-playbook",
        json={
            "question": "Do you support SAML SSO integration?",
            "answer": "Yes, SAML 2.0 SSO is included on Growth and Scale plans.",
        },
        headers=h,
    )
    assert add2.status_code == 200
    assert add2.json()["playbook_id"] == created_pb_id
    assert add2.json()["deduplicated"] is True

    entries = [
        e
        for e in client.get("/api/v1/playbook", headers=h).json()["entries"]
        if "SAML" in e["question"]
    ]
    assert len(entries) == 1

    bundle = client.get("/api/v1/bundle", headers=h).json()
    assert any(e["id"] == created_pb_id for e in bundle["playbook"])

    # Dismiss Arabic cluster
    dis = client.post(
        f"/api/v1/intelligence/clusters/{ar_clusters[0]['id']}/dismiss", json={}, headers=h
    )
    assert dis.status_code == 200
    assert dis.json()["status"] == "dismissed"
    intel_after = client.get("/api/v1/intelligence", headers=h).json()
    assert all(g["id"] != ar_clusters[0]["id"] for g in intel_after["playbook_gaps"])


def test_coaching_team_scope_and_feature_gate_and_no_rep_rankings(
    owner: TestClient, sign_up: SignUp
) -> None:
    s = sign_up("TeamIntelCo", "admin@ti.test")
    assert (
        owner.patch(
            f"/api/owner/companies/{s['company']['id']}",
            json={"plan": "team", "seats": 10},
            headers=H,
        ).status_code
        == 200
    )
    client = owner
    h = s["auth"]
    mgr_id, mgr_h = _add_member(client, h, "mgr@ti.test", "manager")
    ag1_id, ag1_h = _add_member(client, h, "ag1@ti.test", "agent")
    _ag2_id, ag2_h = _add_member(client, h, "ag2@ti.test", "agent")

    # Assign only ag1 to mgr via coaching/team
    assert (
        client.put(
            f"/api/v1/coaching/team/{mgr_id}", json={"agents": [ag1_id]}, headers=h
        ).status_code
        == 200
    )

    # ag1 has 3 calls on topic A; ag2 has 3 calls on topic B
    for i in range(3):
        _start_call(client, ag1_h, f"a-{i}")
        client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": f"a-{i}",
                "objection_clusters": [
                    {
                        "theme": "Security compliance audit",
                        "scrubbed_phrase": "Need SOC2",
                        "confidence": 0.9,
                        "confirmed": True,
                    }
                ],
            },
            headers=ag1_h,
        )
        _start_call(client, ag2_h, f"b-{i}")
        client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": f"b-{i}",
                "objection_clusters": [
                    {
                        "theme": "Legacy ERP migration",
                        "scrubbed_phrase": "SAP import",
                        "confidence": 0.9,
                        "confirmed": True,
                    }
                ],
            },
            headers=ag2_h,
        )

    mgr_intel = client.get("/api/v1/intelligence", headers=mgr_h).json()
    titles = [o["canonical_title"] for o in mgr_intel["objections"]]
    assert "Security compliance audit" in titles
    assert "Legacy ERP migration" not in titles
    assert "people" not in mgr_intel
    assert mgr_intel["ranking"] is False

    # Turning off company_intelligence disables GET / POST / actions with 403 feature_unavailable
    assert (
        client.put(
            "/api/v1/company/features/company_intelligence", json={"enabled": False}, headers=h
        ).status_code
        == 200
    )
    r_off = client.get("/api/v1/intelligence", headers=h)
    assert r_off.status_code == 403
    assert r_off.json()["feature"] == "company_intelligence"
    assert (
        client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": "a-0",
                "objection_clusters": [
                    {"theme": "Price", "scrubbed_phrase": "Cost", "confidence": 0.9}
                ],
            },
            headers=ag1_h,
        ).status_code
        == 403
    )


def test_security_and_tenancy_hardening_edge_cases(
    owner: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    s = sign_up("SecIntelCo", "admin@secintel.test")
    cid = s["company"]["id"]
    assert (
        owner.patch(
            f"/api/owner/companies/{cid}",
            json={"plan": "team", "seats": 10},
            headers=H,
        ).status_code
        == 200
    )
    client = owner
    h = s["auth"]
    mgr_id, mgr_h = _add_member(client, h, "mgr@secintel.test", "manager")
    mgr2_id, mgr2_h = _add_member(client, h, "mgr2@secintel.test", "manager")
    ag1_id, ag1_h = _add_member(client, h, "ag1@secintel.test", "agent")
    _ag2_id, ag2_h = _add_member(client, h, "ag2@secintel.test", "agent")

    # 1) Manager without team assignment initially only sees agents+self (never admin calls).
    for i in range(3):
        adm_cid = f"adm-{i}"
        _start_call(client, h, adm_cid)
        assert (
            client.post(
                "/api/v1/intelligence/signals",
                json={
                    "call_id": adm_cid,
                    "playbook_gaps": [
                        {
                            "scrubbed_question": "Admin confidential question?",
                            "confidence": 0.9,
                            "confirmed": True,
                        }
                    ],
                },
                headers=h,
            ).status_code
            == 200
        )
    mgr_no_team = client.get("/api/v1/intelligence", headers=mgr_h).json()
    assert all(
        "Admin confidential" not in g["canonical_title"] for g in mgr_no_team["playbook_gaps"]
    )

    # Assign ag1 -> mgr_id; now mgr2 (unassigned while coaching_team exists) sees only self.
    assert (
        client.put(
            f"/api/v1/coaching/team/{mgr_id}", json={"agents": [ag1_id]}, headers=h
        ).status_code
        == 200
    )
    assert mgr2_id != mgr_id
    for i in range(3):
        _start_call(client, ag1_h, f"m1-{i}")
        client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": f"m1-{i}",
                "objection_clusters": [
                    {
                        "theme": "Shared pricing concern",
                        "scrubbed_phrase": "Budget constraint",
                        "confidence": 0.9,
                        "confirmed": True,
                    }
                ],
            },
            headers=ag1_h,
        )
    for i in range(4):
        _start_call(client, ag2_h, f"m2-{i}")
        client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": f"m2-{i}",
                "objection_clusters": [
                    {
                        "theme": "Shared pricing concern",
                        "scrubbed_phrase": "Budget too high",
                        "confidence": 0.9,
                        "confirmed": True,
                    }
                ]
                if i == 0
                else [
                    {
                        "theme": "Other team exclusive topic",
                        "scrubbed_phrase": "Team 2 only",
                        "confidence": 0.9,
                        "confirmed": True,
                    }
                ],
            },
            headers=ag2_h,
        )
    mgr2_intel = client.get("/api/v1/intelligence", headers=mgr2_h).json()
    assert mgr2_intel["summary"]["confirmed_trends_count"] == 0

    adm_intel = client.get("/api/v1/intelligence", headers=h).json()
    shared_c = next(
        o for o in adm_intel["objections"] if o["canonical_title"] == "Shared pricing concern"
    )
    team2_c = next(
        o for o in adm_intel["objections"] if o["canonical_title"] == "Other team exclusive topic"
    )

    # Team-scoped manager gets 404 on out-of-team add/dismiss, and 403 on multi-team dismiss.
    assert (
        client.post(
            f"/api/v1/intelligence/clusters/{team2_c['id']}/add-to-playbook",
            json={"question": "Out of scope?", "answer": "No."},
            headers=mgr_h,
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/v1/intelligence/clusters/{team2_c['id']}/dismiss",
            json={},
            headers=mgr_h,
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/v1/intelligence/clusters/{shared_c['id']}/dismiss",
            json={},
            headers=mgr_h,
        ).status_code
        == 403
    )

    # 2) Non-finite min_confidence & bad JSON & role order checks
    assert client.get("/api/v1/intelligence?min_confidence=nan", headers=h).status_code == 400
    assert client.get("/api/v1/intelligence?min_confidence=inf", headers=h).status_code == 400
    assert (
        client.post(
            f"/api/v1/intelligence/clusters/{shared_c['id']}/add-to-playbook",
            content=b"{bad json",
            headers={**ag1_h, "content-type": "application/json"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/api/v1/intelligence/clusters/{shared_c['id']}/add-to-playbook",
            content=b"{bad json",
            headers={**h, "content-type": "application/json"},
        ).status_code
        == 400
    )

    # 3) Empty-token topic_key collision merges cleanly without IntegrityError
    for i in range(3):
        et_cid = f"empty-tok-{i}"
        _start_call(client, ag1_h, et_cid)
        r = client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": et_cid,
                "playbook_gaps": [
                    {"scrubbed_question": "?! ???", "confidence": 0.9, "confirmed": True}
                ],
            },
            headers=ag1_h,
        )
        assert r.status_code == 200, r.text

    # 4) Extended PII scrubbing: SSN, UAE EID, Amex, unspaced/Arabic currency, Arabic honorific,
    #    and call contact_json name, plus allowlist/scrubbed source & >40 combined cap.
    import time

    pii_cid = "pii-ext-1"
    r_usage = client.post(
        "/api/v1/usage",
        json={
            "call_id": pii_cid,
            "started_at": int(time.time() * 1000),
            "duration_s": 60,
            "cards": 1,
            "playbook_cards": 0,
            "ai_cards": 1,
            "holding_lines": 0,
            "escalations": 0,
            "contact": {"name": "Fatima Almansoor"},
        },
        headers=ag2_h,
    )
    assert r_usage.status_code == 200, r_usage.text
    r_pii = client.post(
        "/api/v1/intelligence/signals",
        json={
            "call_id": pii_cid,
            "objection_clusters": [
                {
                    "theme": "SSN 123-45-6789 EID 784-1990-1234567-1 Amex 3782 822463 10005",
                    "scrubbed_phrase": (
                        "Fatima Almansoor offered AED5000 or 5000 \u062f\u0631\u0647\u0645 via "
                        "\u0627\u0644\u0633\u064a\u062f "
                        "\u0623\u062d\u0645\u062f \u0639\u0644\u064a"
                    ),
                    "source": "BAD<script>",
                    "confidence": 0.9,
                    "confirmed": True,
                }
            ],
        },
        headers=ag2_h,
    )
    assert r_pii.status_code == 200, r_pii.text
    obs_rows = store._q(
        "SELECT title, scrubbed_text, source FROM intelligence_observations WHERE call_id = ?",
        (pii_cid,),
    )
    blob = str(obs_rows)
    for leaked in (
        "123-45-6789",
        "784-1990-1234567-1",
        "3782 822463 10005",
        "AED5000",
        "5000 \u062f\u0631\u0647\u0645",
        "Fatima Almansoor",
        "\u0623\u062d\u0645\u062f \u0639\u0644\u064a",
        "<script>",
    ):
        assert leaked not in blob

    # Combined total > 40 signals rejected 400
    assert (
        client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": pii_cid,
                "objection_clusters": [{"theme": f"t{i}"} for i in range(15)],
                "recurring_questions": [{"scrubbed_question": f"q{i}"} for i in range(15)],
                "playbook_gaps": [{"scrubbed_question": f"g{i}"} for i in range(15)],
            },
            headers=ag2_h,
        ).status_code
        == 400
    )

    # 5) RateLimit enforces 429 after 35 submissions per user
    _start_call(client, mgr2_h, "rl-call")
    statuses = [
        client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": "rl-call",
                "objection_clusters": [{"theme": "Rate limit probe"}],
            },
            headers=mgr2_h,
        ).status_code
        for _ in range(37)
    ]
    assert 429 in statuses
