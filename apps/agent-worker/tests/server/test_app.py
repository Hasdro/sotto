"""The Sotto server end to end through Starlette's test client (D-020): calls over /ws, the web
app, access-code sign-in, and the Keys & providers API (P6.7)."""

from __future__ import annotations

import dataclasses
import json
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from sotto_worker.protocol.demo import DemoServerMessage
from sotto_worker.server import app as app_module
from sotto_worker.server.keytest import KeyCheck
from sotto_worker.server.store import Store
from tests.server.conftest import CODE, PUBLIC, MakeClient

JSON = {"content-type": "application/json"}
SECRET_KEY_VALUE = "fake-" + "k" * 20  # not a real key; built so scanners see no literal


def collect(ws: Any, until_done_cards: int, *, extra: str | None = None) -> list[dict[str, Any]]:
    got: list[dict[str, Any]] = []
    done = 0
    while done < until_done_cards or (extra and not any(m["type"] == extra for m in got)):
        msg = json.loads(ws.receive_text())
        DemoServerMessage.model_validate(msg)  # every message obeys the shared protocol
        got.append(msg)
        if msg["type"] == "card" and msg["card"]["done"]:
            done += 1
    return got


# --- calls ---------------------------------------------------------------------------------


def test_typed_question_gets_a_playbook_card_and_is_kept_in_history(
    make_client: MakeClient, store: Store
) -> None:
    client = make_client()
    with client.websocket_connect("/ws") as ws:
        hello = json.loads(ws.receive_text())
        assert hello["type"] == "hello"
        assert hello["mode"] == "fake"
        assert hello["stt_vendor"] is None
        assert {s["id"] for s in hello["scenarios"]} >= {"price-objection", "hard-questions"}
        ws.send_text(
            json.dumps({"type": "say", "speaker": "customer", "text": "What's the payment plan?"})
        )
        msgs = collect(ws, 1)
        ws.send_text(json.dumps({"type": "end"}))
        ended = json.loads(ws.receive_text())
    types = [m["type"] for m in msgs]
    assert types[:3] == ["call_started", "transcript", "turn_end"]
    cards = [m["card"] for m in msgs if m["type"] == "card"]
    assert cards[0]["source"] == "playbook"
    assert next(m for m in msgs if m["type"] == "turn_end")["turn_id"] == cards[0]["turn_id"]
    assert ended["type"] == "call_ended"
    calls = client.get("/api/calls").json()["calls"]
    assert calls[0]["title"] == "Typed call"
    assert calls[0]["cards"] == 1
    detail = client.get(f"/api/calls/{calls[0]['id']}").json()
    line, shown = detail["transcript"][:2]
    assert (line["kind"], line["speaker"], line["text"]) == (
        "line",
        "customer",
        "What's the payment plan?",
    )
    assert shown["kind"] == "card"
    assert shown["source"] == "playbook"
    assert shown["text"] == cards[0]["delta"] + "".join(c["delta"] for c in cards[1:])


def test_got_it_is_taken_silently_and_the_next_question_still_gets_a_card(
    make_client: MakeClient,
) -> None:
    # D-165: hold and release run in the client engine (D-022); this demo server holds nothing.
    client = make_client()
    with client.websocket_connect("/ws") as ws:
        ws.receive_text()
        ws.send_text(
            json.dumps({"type": "say", "speaker": "customer", "text": "What's the payment plan?"})
        )
        first = [m["card"] for m in collect(ws, 1) if m["type"] == "card"]
        ws.send_text(json.dumps({"type": "got_it", "card_id": first[0]["card_id"]}))
        ws.send_text(
            json.dumps({"type": "say", "speaker": "customer", "text": "When is handover?"})
        )
        msgs = collect(ws, 1)
    assert [m for m in msgs if m["type"] == "error"] == []
    second = next(m["card"] for m in msgs if m["type"] == "card")
    assert second["turn_id"] != first[0]["turn_id"]


def test_scenario_playback_never_carries_agent_cards(make_client: MakeClient) -> None:
    client = make_client()
    with client.websocket_connect("/ws") as ws:
        ws.receive_text()
        ws.send_text(json.dumps({"type": "start", "scenario_id": "price-objection"}))
        msgs = collect(ws, 4, extra="escalation")
    first = [m["card"]["source"] for m in msgs if m["type"] == "card" and m["card"]["seq"] == 0]
    assert sorted(first) == ["holding", "holding", "holding", "playbook"]


def test_invalid_message_gets_an_error_and_audio_without_stt_is_refused(
    make_client: MakeClient,
) -> None:
    client = make_client()
    with client.websocket_connect("/ws") as ws:
        ws.receive_text()
        ws.send_text(json.dumps({"type": "say", "speaker": "manager", "text": "hi"}))
        assert json.loads(ws.receive_text())["type"] == "error"
        ws.send_text(json.dumps({"type": "audio_start", "sample_rate": 16000}))
        assert json.loads(ws.receive_text())["type"] == "call_started"
        err = json.loads(ws.receive_text())
        assert err["type"] == "error"
        assert "speech-to-text" in err["message"]


def test_foreign_origin_socket_is_refused(make_client: MakeClient) -> None:
    client = make_client()
    with (
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect("/ws", headers={"origin": "https://evil.example"}) as ws,
    ):
        ws.receive_text()


# --- the web app ---------------------------------------------------------------------------


def test_serves_the_web_app_with_spa_fallback_and_no_traversal(make_client: MakeClient) -> None:
    client = make_client()
    assert client.get("/").text == "<!doctype html><title>Sotto</title>"
    assert client.get("/_expo/app.js").text == "console.log(1)"
    assert client.get("/call").status_code == 200  # client-side route
    assert client.get("/..%2f..%2fetc/passwd").status_code == 404
    assert client.get("/missing.js").status_code == 404
    assert client.get("/healthz").json() == {"ok": True}
    assert client.get("/").headers["x-frame-options"] == "DENY"


# --- hosted mode: access code --------------------------------------------------------------


def sign_in(client: TestClient, code: str = CODE) -> int:
    r = client.post("/api/session", json={"code": code}, headers={"origin": PUBLIC})
    return r.status_code


def test_hosted_mode_needs_the_access_code(make_client: MakeClient) -> None:
    client = make_client(hosted=True)
    assert client.get("/api/me").json() == {"auth_required": True, "signed_in": False}
    assert client.get("/api/providers").status_code == 401
    with pytest.raises(WebSocketDisconnect), client.websocket_connect("/ws") as ws:
        ws.receive_text()
    assert sign_in(client, "wrong-code") == 401
    assert sign_in(client) == 200
    cookie = client.cookies.get("sotto_session")
    assert cookie
    assert client.get("/api/me").json()["signed_in"] is True
    assert client.get("/api/providers").status_code == 200
    # the test client does not send Secure cookies over ws://, so pass it as a browser would
    headers = {"origin": PUBLIC, "cookie": f"sotto_session={cookie}"}
    with client.websocket_connect("/ws", headers=headers) as ws:
        assert json.loads(ws.receive_text())["type"] == "hello"


def test_hosted_sign_in_refuses_another_origin_and_sets_a_strict_secure_cookie(
    make_client: MakeClient,
) -> None:
    client = make_client(hosted=True)
    r = client.post("/api/session", json={"code": CODE}, headers={"origin": "https://evil.example"})
    assert r.status_code == 403
    r = client.post("/api/session", json={"code": CODE}, headers={"origin": PUBLIC})
    header = r.headers["set-cookie"].lower()
    assert "httponly" in header
    assert "secure" in header
    assert "samesite=strict" in header


def test_repeated_wrong_codes_are_rate_limited(make_client: MakeClient) -> None:
    client = make_client(hosted=True)
    statuses = [sign_in(client, f"guess-{i}") for i in range(11)]
    assert statuses[-1] == 429
    assert sign_in(client) == 429  # even the right code waits out the window


# --- keys & providers (P6.7) ---------------------------------------------------------------


def test_a_saved_key_is_never_returned_and_shows_as_set(
    make_client: MakeClient, store: Store
) -> None:
    client = make_client()
    r = client.put("/api/providers/groq/key", json={"key": SECRET_KEY_VALUE}, headers=JSON)
    assert r.status_code == 200
    assert SECRET_KEY_VALUE not in r.text
    groq = next(p for p in r.json()["providers"] if p["id"] == "groq")
    assert groq["key_set"] is True
    assert groq["key_source"] == "panel"
    assert groq["key_page"] == "https://console.groq.com/keys"
    for path in ("/api/providers", "/api/audit", "/api/calls"):
        assert SECRET_KEY_VALUE not in client.get(path).text
    assert store.env_overlay({})["GROQ_API_KEY"] == SECRET_KEY_VALUE
    r = client.delete("/api/providers/groq/key")
    assert next(p for p in r.json()["providers"] if p["id"] == "groq")["key_set"] is False
    actions = [e["action"] for e in client.get("/api/audit").json()["entries"]]
    assert actions[:2] == ["key.delete", "key.set"]


def test_server_env_keys_show_as_set_without_their_value(make_client: MakeClient) -> None:
    client = make_client(env={"DEEPGRAM_API_KEY": "dg-secret-value-123"})
    body = client.get("/api/providers")
    deepgram = next(p for p in body.json()["providers"] if p["id"] == "deepgram")
    assert deepgram["key_set"] is True
    assert deepgram["key_source"] == "server"
    assert "dg-secret-value-123" not in body.text


@pytest.mark.parametrize("bad", ["short", "has space in it", "ключ-не-ascii-123", "x" * 401])
def test_implausible_keys_are_refused(make_client: MakeClient, bad: str) -> None:
    client = make_client()
    r = client.put("/api/providers/groq/key", json={"key": bad}, headers=JSON)
    assert r.status_code == 400


def test_state_changes_need_json_and_the_right_origin(make_client: MakeClient) -> None:
    client = make_client(hosted=True)
    sign_in(client)
    r = client.put(
        "/api/providers/groq/key",
        content=b"key=abc",
        headers={"content-type": "application/x-www-form-urlencoded", "origin": PUBLIC},
    )
    assert r.status_code == 415
    r = client.put(
        "/api/providers/groq/key",
        json={"key": SECRET_KEY_VALUE},
        headers={"origin": "https://evil.example"},
    )
    assert r.status_code == 403


def test_test_button_records_the_result_and_models(
    make_client: MakeClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[str] = []

    async def fake_check(provider: Any, key: str) -> KeyCheck:
        seen.append(key)
        return KeyCheck(True, "key works; 2 models available", ("model-a", "model-b"))

    monkeypatch.setattr(app_module, "check_key", fake_check)
    client = make_client()
    assert client.post("/api/providers/groq/test", headers=JSON).status_code == 400  # no key
    client.put("/api/providers/groq/key", json={"key": SECRET_KEY_VALUE}, headers=JSON)
    r = client.post("/api/providers/groq/test", headers=JSON)
    assert r.json()["result"] == {"ok": True, "detail": "key works; 2 models available"}
    groq = next(p for p in r.json()["providers"] if p["id"] == "groq")
    assert groq["test"]["ok"] is True
    assert {"model-a", "model-b"} <= set(groq["models"])
    assert seen == [SECRET_KEY_VALUE]
    assert SECRET_KEY_VALUE not in r.text


def test_stage_choice_is_validated_saved_and_reset(make_client: MakeClient) -> None:
    client = make_client()
    stages = {s["id"]: s for s in client.get("/api/providers").json()["stages"]}
    assert stages["stt"]["provider_id"] == "assemblyai"
    assert stages["stt"]["source"] == "default"
    assert stages["suggest"]["provider_id"] == "deepseek"
    r = client.put(
        "/api/stages/suggest", json={"provider_id": "deepgram", "model": "nova-3"}, headers=JSON
    )
    assert r.status_code == 400  # a speech vendor cannot write cards
    r = client.put(
        "/api/stages/stt", json={"provider_id": "speechmatics", "model": "enhanced"}, headers=JSON
    )
    assert r.status_code == 200
    stt = next(s for s in r.json()["stages"] if s["id"] == "stt")
    assert (stt["provider_id"], stt["model"], stt["source"]) == (
        "speechmatics",
        "enhanced",
        "panel",
    )
    r = client.delete("/api/stages/stt", headers=JSON)
    stt = next(s for s in r.json()["stages"] if s["id"] == "stt")
    assert stt["source"] == "default"


# --- security review fixes (2026-10-21) ----------------------------------------------------


def test_oversized_sign_in_bodies_are_refused_before_they_are_read(make_client: MakeClient) -> None:
    client = make_client(hosted=True)
    big = b'{"code": "' + b"x" * 20_000 + b'"}'
    r = client.post(
        "/api/session", content=big, headers={"origin": PUBLIC, "content-type": "application/json"}
    )
    assert r.status_code == 400

    def chunks() -> Any:
        yield b'{"code": "'
        for _ in range(10):
            yield b"x" * 4096  # no Content-Length: the stream itself is capped

    r = client.post("/api/session", content=chunks(), headers={"origin": PUBLIC})
    assert r.status_code == 400


def test_every_response_carries_the_security_headers(make_client: MakeClient) -> None:
    client = make_client(hosted=True)
    for path in ("/", "/api/me", "/api/providers", "/missing.js"):
        headers = client.get(path).headers
        assert "frame-ancestors 'none'" in headers["content-security-policy"], path
        assert headers["x-content-type-options"] == "nosniff"


def test_changing_the_access_code_signs_everyone_out(store: Store) -> None:
    from sotto_worker.server.auth import AccessGate
    from tests.server.conftest import SECRET

    token = AccessGate(CODE, SECRET).issue()
    assert AccessGate(CODE, SECRET).valid(token)
    assert not AccessGate("a-new-code-99", SECRET).valid(token)


def test_sign_out_needs_the_site_origin(make_client: MakeClient) -> None:
    client = make_client(hosted=True)
    assert (
        client.delete("/api/session", headers={"origin": "https://evil.example"}).status_code == 403
    )
    assert client.delete("/api/session", headers={"origin": PUBLIC}).status_code == 200


def test_the_audit_log_names_the_client(make_client: MakeClient) -> None:
    client = make_client()
    client.put("/api/providers/groq/key", json={"key": SECRET_KEY_VALUE}, headers=JSON)
    [entry] = client.get("/api/audit").json()["entries"]
    assert entry["detail"] == "GROQ_API_KEY (from testclient)"


def test_open_call_sockets_are_capped(
    make_client: MakeClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app_module, "MAX_LIVE_CALLS", 1)
    client = make_client()
    with client.websocket_connect("/ws") as first:
        assert json.loads(first.receive_text())["type"] == "hello"
        with pytest.raises(WebSocketDisconnect), client.websocket_connect("/ws") as second:
            second.receive_text()
    with client.websocket_connect("/ws") as again:  # the slot is free once the first closes
        assert json.loads(again.receive_text())["type"] == "hello"


# --- escalations → inbox → playbook (R2 steps 4-5) -----------------------------------------


def test_an_escalated_question_is_answered_added_and_used_by_the_next_call(
    make_client: MakeClient, store: Store, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sotto_worker.playbook import PlaybookEntry, PlaybookIndex
    from tests.server.conftest import fast_runtime

    def runtime_with_added() -> Any:
        base = fast_runtime()
        added = [
            PlaybookEntry(f"inbox#{e['id']}", "faq", e["question"], e["answer"], tags=("x",))
            for e in store.playbook_added()
        ]
        return dataclasses.replace(base, playbook=PlaybookIndex([*base.playbook.entries, *added]))

    client = make_client(runtime=runtime_with_added)
    question = "Can I pay the deposit in bitcoin?"
    with client.websocket_connect("/ws") as ws:
        ws.receive_text()
        ws.send_text(json.dumps({"type": "say", "speaker": "customer", "text": question}))
        collect(ws, 1, extra="escalation")
        ws.send_text(json.dumps({"type": "end"}))
        ws.receive_text()
    [item] = client.get("/api/escalations").json()["escalations"]
    assert (item["question"], item["status"]) == (question, "open")
    url = f"/api/escalations/{item['id']}"
    too_long = " ".join(["word"] * 26)
    assert client.put(f"{url}/answer", json={"answer": too_long}, headers=JSON).json() == {
        "error": "too_long"
    }
    answer = "We take bank transfer and cards only, not crypto."
    r = client.post(f"{url}/playbook", json={"answer": answer}, headers=JSON)
    assert r.json()["escalations"][0]["status"] == "added"
    again = client.post(f"{url}/playbook", json={"answer": answer}, headers=JSON)
    assert again.json() == {"error": "already_added"}
    assert client.get("/api/playbook/added").json()["entries"][0]["answer"] == answer
    with client.websocket_connect("/ws") as ws:  # the next call answers from the playbook
        ws.receive_text()
        ws.send_text(json.dumps({"type": "say", "speaker": "customer", "text": question}))
        msgs = collect(ws, 1)
    card = next(m["card"] for m in msgs if m["type"] == "card")
    assert card["source"] == "playbook"
    assert card["delta"].startswith("We take bank transfer")


def test_company_settings_are_validated_saved_and_audited(make_client: MakeClient) -> None:
    client = make_client()
    start = client.get("/api/company/settings").json()["settings"]
    assert start == {
        "ai_answers_allowed": True,
        "backup_allowed": True,
        "agent_context": True,
        "card_language": "auto",
    }
    r = client.put("/api/company/settings", json={"ai_answers_allowed": False}, headers=JSON)
    assert r.json()["settings"]["ai_answers_allowed"] is False
    for bad in ({"card_language": "fr"}, {"ai_answers_allowed": "no"}, {"is_admin": True}):
        assert client.put("/api/company/settings", json=bad, headers=JSON).status_code == 400
    [entry] = client.get("/api/audit").json()["entries"]
    assert entry["detail"].startswith("ai_answers_allowed = false")


# --- playbook editor (P3.5) ----------------------------------------------------------------


def test_managers_add_edit_and_delete_their_own_playbook_answers(make_client: MakeClient) -> None:
    client = make_client()
    start = client.get("/api/playbook").json()["entries"]
    files = [e for e in start if e["source"] == "file"]
    assert files
    assert any(e["question"] == "What is the payment plan?" for e in files)
    body = {"question": "Do you allow pets?", "answer": "One cat or small dog.", "tags": ["pets"]}
    r = client.post("/api/playbook", json=body, headers=JSON)
    [mine] = [e for e in r.json()["entries"] if e["source"] == "custom"]
    assert (mine["question"], mine["answer"], mine["tags"]) == (
        "Do you allow pets?",
        "One cat or small dog.",
        ["pets"],
    )
    edited = {**body, "answer": "One cat or small dog, with building approval."}
    r = client.put(f"/api/playbook/{mine['id']}", json=edited, headers=JSON)
    assert next(e for e in r.json()["entries"] if e["id"] == mine["id"])["answer"].endswith(
        "approval."
    )
    too_long = {**body, "answer": " ".join(["word"] * 26)}
    assert client.post("/api/playbook", json=too_long, headers=JSON).json() == {"error": "too_long"}
    assert client.delete(f"/api/playbook/{files[0]['id']}").status_code == 409  # file: read-only
    r = client.delete(f"/api/playbook/{mine['id']}")
    assert not [e for e in r.json()["entries"] if e["source"] == "custom"]
    actions = [e["action"] for e in client.get("/api/audit").json()["entries"]]
    assert actions[:3] == ["playbook.delete", "playbook.edit", "playbook.add"]


# --- model speed + R1 guard (P6.4) ---------------------------------------------------------


def test_fake_mode_never_measures_a_real_model(
    tmp_path: Path, static_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """--fake with a key set: the speed check would call the vendor, so it is refused."""
    from sotto_worker.server.__main__ import build, parser
    from sotto_worker.server.benchmark import Bench

    measured: list[str] = []

    async def spy(route: Any, env: Any) -> Bench:
        measured.append(route.model)
        return Bench(True, 480, 870, 3)

    monkeypatch.setattr(app_module, "benchmark", spy)
    args = parser().parse_args(["--fake", "--static", str(static_dir)])
    env = {
        "SOTTO_DATA_DIR": str(tmp_path / "d"),
        "SOTTO_SECRET_KEY": "x" * 40,
        "GROQ_API_KEY": "gsk-test-not-real",
    }
    _config, app = build(args, env)
    with TestClient(app) as client:
        r = client.post("/api/stages/suggest/benchmark", headers=JSON)
        stages = client.get("/api/providers").json()["stages"]
    assert r.status_code == 400
    assert "--fake" in r.json()["error"]
    assert measured == []
    assert next(s for s in stages if s["id"] == "suggest")["benchmark"] is None


def test_measuring_a_stage_records_its_speed_and_the_r1_guard_refuses_slow_models(
    make_client: MakeClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sotto_worker.server.benchmark import Bench

    speeds = {
        "deepseek-flash": Bench(True, 480, 870, 3),
        "slow-model": Bench(True, 1400, 2100, 3),
    }
    measured: list[str] = []

    async def fake_benchmark(route: Any, env: Any) -> Bench:
        measured.append(route.model)
        return speeds[route.model]

    monkeypatch.setattr(app_module, "benchmark", fake_benchmark)
    client = make_client()
    r = client.post("/api/stages/suggest/benchmark", headers=JSON)
    suggest = next(s for s in r.json()["stages"] if s["id"] == "suggest")
    assert suggest["live"] is True
    assert suggest["deadline_ms"] == 1150  # D-025
    assert (suggest["benchmark"]["p50_ms"], suggest["benchmark"]["worst_ms"]) == (480, 870)
    assert client.post("/api/stages/stt/benchmark", headers=JSON).status_code == 400

    # a slow model, once measured, cannot be chosen for a live stage...
    client.put(
        "/api/stages/summary", json={"provider_id": "groq", "model": "slow-model"}, headers=JSON
    )
    client.post("/api/stages/summary/benchmark", headers=JSON)
    r = client.put(
        "/api/stages/suggest", json={"provider_id": "groq", "model": "slow-model"}, headers=JSON
    )
    assert r.status_code == 400
    assert "1400 ms" in r.json()["error"]
    # ...but stays fine for an after-call stage
    summary = next(s for s in client.get("/api/providers").json()["stages"] if s["id"] == "summary")
    assert summary["model"] == "slow-model"
    assert summary["live"] is False
    assert measured == ["deepseek-flash", "slow-model"]


def test_the_next_call_on_the_same_screen_uses_a_playbook_change(
    make_client: MakeClient, store: Store
) -> None:
    """Review H1: one socket, two calls; an answer added in between is used by the second."""
    from sotto_worker.playbook import PlaybookEntry, PlaybookIndex
    from tests.server.conftest import fast_runtime

    def runtime_with_mine() -> Any:
        base = fast_runtime()
        mine = [
            PlaybookEntry(e["id"], "faq", e["question"], e["answer"], tags=tuple(e["tags"]))
            for e in store.editable_playbook()
        ]
        return dataclasses.replace(base, playbook=PlaybookIndex([*base.playbook.entries, *mine]))

    client = make_client(runtime=runtime_with_mine)
    question = "Do you allow pets in the building?"
    with client.websocket_connect("/ws") as ws:
        ws.receive_text()
        ws.send_text(json.dumps({"type": "say", "speaker": "customer", "text": question}))
        first = collect(ws, 1, extra="escalation")
        assert next(m["card"] for m in first if m["type"] == "card")["source"] == "holding"
        client.post(
            "/api/playbook",
            json={"question": question, "answer": "One cat or small dog per apartment."},
            headers=JSON,
        )
        ws.send_text(json.dumps({"type": "start"}))  # a new call on the same screen
        ws.send_text(json.dumps({"type": "say", "speaker": "customer", "text": question}))
        second = collect(ws, 1)
    card = next(m["card"] for m in second if m["type"] == "card")
    assert card["source"] == "playbook"
    assert card["delta"].startswith("One cat")


def test_a_removed_inbox_answer_can_be_added_again(make_client: MakeClient, store: Store) -> None:
    item = store.add_escalation("call-1", "Can I pay in bitcoin?", "h1")
    assert item is not None
    store.add_to_playbook(item, "No, bank transfer or card only.")
    client = make_client()
    assert client.delete(f"/api/playbook/inbox:{item}").status_code == 200
    r = client.post(
        f"/api/escalations/{item}/playbook", json={"answer": "Card only."}, headers=JSON
    )
    assert r.status_code == 200
    assert r.json()["escalations"][0]["status"] == "added"


# --- the owner's own OpenAI-compatible endpoints (P6.4, R6) ---------------------------------


def test_a_local_endpoint_is_added_tested_chosen_and_removed(
    make_client: MakeClient, store: Store, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fake_check(provider: Any, key: str) -> KeyCheck:
        assert key == ""  # Ollama: no key, no Authorization header
        return KeyCheck(True, "key works; 1 models available", ("llama3.2:3b",))

    monkeypatch.setattr(app_module, "check_key", fake_check)
    client = make_client()
    body = {"name": "Ollama on the Mac", "base_url": "http://localhost:11434/v1/"}
    r = client.post("/api/endpoints", json=body, headers=JSON)
    assert r.status_code == 200
    mine = next(p for p in r.json()["providers"] if p["id"] == "custom-ollama-on-the-mac")
    assert (mine["custom"], mine["base_url"], mine["kind"]) == (
        True,
        "http://localhost:11434/v1",
        "llm",
    )
    r = client.post("/api/providers/custom-ollama-on-the-mac/test", headers=JSON)
    assert r.json()["result"]["ok"] is True
    mine = next(p for p in r.json()["providers"] if p["id"] == "custom-ollama-on-the-mac")
    assert mine["models"] == ["llama3.2:3b"]
    r = client.put(
        "/api/stages/summary",
        json={"provider_id": "custom-ollama-on-the-mac", "model": "llama3.2:3b"},
        headers=JSON,
    )
    assert r.status_code == 200
    assert store.stage_overrides()["summary"] == ("custom-ollama-on-the-mac", "llama3.2:3b")
    r = client.delete("/api/endpoints/custom-ollama-on-the-mac")
    assert not [p for p in r.json()["providers"] if p["id"].startswith("custom-")]
    assert "summary" not in store.stage_overrides()


@pytest.mark.parametrize(
    ("base_url", "key", "why"),
    [
        ("http://gpu.example.com/v1", "sk-1234567890", "only sent over https"),
        ("http://169.254.169.254/latest", "", "not allowed"),
        ("http://metadata.google.internal/v1", "", "not allowed"),
        ("https://user:pass@gpu.example.com/v1", "", "not in the address"),
        ("file:///etc/passwd", "", "http"),
    ],
)
def test_unsafe_endpoints_are_refused(
    make_client: MakeClient, base_url: str, key: str, why: str
) -> None:
    client = make_client()
    r = client.post(
        "/api/endpoints", json={"name": "Box", "base_url": base_url, "key": key}, headers=JSON
    )
    assert r.status_code == 400
    assert why in r.json()["error"]


def test_an_endpoint_key_only_goes_to_its_own_host(make_client: MakeClient, store: Store) -> None:
    from sotto_worker.adapters.factory import platform_key
    from sotto_worker.router import StageRoute
    from sotto_worker.server.catalog import endpoint_env

    client = make_client()
    fake_key = "fake-" + "v" * 12  # not a real key; built so scanners see no literal
    body = {"name": "vLLM", "base_url": "https://gpu.example.com/v1", "key": fake_key}
    r = client.post("/api/endpoints", json=body, headers=JSON)
    assert fake_key not in r.text
    env = {**store.env_overlay({}), **endpoint_env(store.endpoints())}
    good = StageRoute("openai_compatible", "m", base_url="https://gpu.example.com/v1",
                      api_key_env="ENDPOINT_CUSTOMVLLM_KEY")  # fmt: skip
    assert platform_key(good, env) == fake_key
    moved = dataclasses.replace(good, base_url="https://evil.example/v1")
    with pytest.raises(ValueError, match=r"may only be sent to gpu\.example\.com"):
        platform_key(moved, env)


def test_a_key_is_refused_for_a_plain_http_endpoint(make_client: MakeClient) -> None:
    client = make_client()
    client.post(
        "/api/endpoints", json={"name": "LM Studio", "base_url": "http://10.0.0.9:1234/v1"},
        headers=JSON,
    )  # fmt: skip
    r = client.put(
        "/api/providers/custom-lm-studio/key", json={"key": SECRET_KEY_VALUE}, headers=JSON
    )
    assert r.status_code == 400
    assert "https" in r.json()["error"]
