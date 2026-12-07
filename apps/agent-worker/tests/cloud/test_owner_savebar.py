"""SS-106: the section Save bar script is served and loaded by both owner pages."""

from __future__ import annotations

import re

from starlette.testclient import TestClient

PAGE_SCRIPTS = {"/owner": "platform.js", "/owner/company.html": "company.js"}


def test_savebar_js_is_served_with_the_owner_policy(client: TestClient) -> None:
    r = client.get("/owner/savebar.js")
    assert r.status_code == 200
    assert "script-src 'self'" in r.headers["content-security-policy"]
    assert "window.SaveBar" in r.text


def test_both_pages_load_savebar_js_before_their_page_scripts(client: TestClient) -> None:
    for page, script in PAGE_SCRIPTS.items():
        html = client.get(page).text
        assert html.index('src="/owner/savebar.js"') < html.index(f'src="/owner/{script}"'), page


def test_converted_sections_have_no_per_row_save_buttons(client: TestClient) -> None:
    company = client.get("/owner/company.js").text
    platform = client.get("/owner/platform.js").text
    for label in ("Save plan", "Save mailbox", "Save keys", "Save number", "Save templates"):
        assert f'"{label}"' not in company, label
    assert not re.search(r'\n\s+"Save",\n', company)
    assert not re.search(r'btn\(\s*"Save"', platform)
    assert "SaveBar.create" in company
    assert "SaveBar.create" in platform
