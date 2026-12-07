"""SS-203: one shared searchable selector and one shared per-user override component."""

from __future__ import annotations

import re

from starlette.testclient import TestClient

PAGES_WITH_SELECTOR = (
    "/owner",
    "/owner/company.html",
    "/owner/logs.html",
    "/owner/local-models.html",
)
OVERRIDE_PAGES = {"/owner/logs.html": "logs.js", "/owner/local-models.html": "local-models.js"}


def test_selector_and_override_are_served_with_the_owner_policy(client: TestClient) -> None:
    for name, marker in (
        ("selector.js", "window.SearchSelect"),
        ("override.js", "window.UserOverride"),
    ):
        r = client.get(f"/owner/{name}")
        assert r.status_code == 200
        assert "script-src 'self'" in r.headers["content-security-policy"]
        assert marker in r.text


def test_pages_load_selector_before_their_page_scripts(client: TestClient) -> None:
    for page in PAGES_WITH_SELECTOR:
        html = client.get(page).text
        sel = html.index('src="/owner/selector.js"')
        first_page_script = min(
            html.index(f'src="/owner/{s}"')
            for s in ("owner.js", "company.js", "logs.js", "local-models.js")
            if f'src="/owner/{s}"' in html
        )
        assert sel < first_page_script, page


def test_override_pages_load_the_shared_component_and_keep_no_local_copy(
    client: TestClient,
) -> None:
    for page, script in OVERRIDE_PAGES.items():
        html = client.get(page).text
        assert html.index('src="/owner/override.js"') < html.index(f'src="/owner/{script}"')
        assert 'name="user_id"' not in html
        assert "<select" not in re.sub(r"\s+", " ", html)
        src = client.get(f"/owner/{script}").text
        assert "window.UserOverride.create(" in src
        assert "user_id" not in src
        assert "Forced ON" not in src
