"""SS-105: one shared confirmAction() in owner/confirm.js, loaded by both owner pages."""

from __future__ import annotations

import re

from starlette.testclient import TestClient

PAGE_SCRIPTS = {"/owner": "owner.js", "/owner/company.html": "company.js"}


def test_confirm_js_is_served_with_the_owner_policy(client: TestClient) -> None:
    r = client.get("/owner/confirm.js")
    assert r.status_code == 200
    assert "script-src 'self'" in r.headers["content-security-policy"]
    assert "function confirmAction(" in r.text


def test_exactly_one_confirm_action_definition(client: TestClient) -> None:
    for path in (
        "owner.js",
        "platform.js",
        "company.js",
        "logs.js",
        "coach.js",
        "setup.js",
        "local-models.js",
        "confirm.js",
    ):
        src = client.get(f"/owner/{path}").text
        count = len(re.findall(r"function confirmAction\b", src))
        assert count == (1 if path == "confirm.js" else 0), path


def test_both_pages_load_confirm_js_before_their_page_scripts(client: TestClient) -> None:
    for page, script in PAGE_SCRIPTS.items():
        html = client.get(page).text
        confirm = html.index('src="/owner/confirm.js"')
        assert confirm < html.index(f'src="/owner/{script}"'), page
        assert 'id="confirmClose"' in html, page
        assert 'aria-label="Close"' in html, page
