"""SS-405 / U3: an STT main stage on AssemblyAI with no AssemblyAI key really fails, so the
console's "No key — will fail" badge is true. Traced through the server, no live call."""

from __future__ import annotations

from typing import Any

from starlette.testclient import TestClient

from tests.cloud.conftest import ORIGIN, SignUp, minted

H = {"origin": ORIGIN}


def _stage(body: dict[str, Any], stage_id: str) -> dict[str, Any]:
    return next(s for s in body["stages"] if s["id"] == stage_id)


def test_stt_main_without_a_key_is_badged_and_the_call_cannot_get_a_token(
    client: TestClient, owner: TestClient, sign_up: SignUp
) -> None:
    s = sign_up()
    minted.clear()
    stt = _stage(owner.get("/api/owner/providers").json(), "stt")
    assert stt["provider_id"] == "assemblyai"
    assert stt["key_source"] == {
        "source": "missing",
        "label": "No key — will fail",
        "updated_at": None,
    }
    # The call path: the app asks for a short-lived STT token before the audio starts.
    r = client.post("/api/v1/stt-token/assemblyai", headers=s["auth"])
    assert r.status_code == 400
    assert r.json()["code"] == "no_key"
    assert minted == []  # the vendor was never contacted
    # The owner's stage test reports the same state.
    t = owner.post("/api/owner/routes/stt/test", json={}, headers=H)
    assert t.status_code == 200
    assert t.json()["ok"] is False
    assert "No key" in t.json()["detail"]


def test_saving_the_key_clears_the_badge_and_the_token_is_issued(
    client: TestClient, owner: TestClient, sign_up: SignUp
) -> None:
    s = sign_up()
    minted.clear()
    owner.put("/api/owner/keys/ASSEMBLYAI_API_KEY", json={"value": "aai-" + "q" * 20}, headers=H)
    stt = _stage(owner.get("/api/owner/providers").json(), "stt")
    assert stt["key_source"]["source"] == "platform"
    assert client.post("/api/v1/stt-token/assemblyai", headers=s["auth"]).status_code == 200
    assert minted[-1] == ("assemblyai", "aai-" + "q" * 20)
