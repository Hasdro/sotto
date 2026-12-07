"""SS-107: validate.js is served, loaded by both pages and bound at every primary action."""

from __future__ import annotations

from starlette.testclient import TestClient

PAGE_SCRIPTS = {"/owner": "platform.js", "/owner/company.html": "company.js"}


def test_validate_js_is_served_with_the_owner_policy(client: TestClient) -> None:
    r = client.get("/owner/validate.js")
    assert r.status_code == 200
    assert "script-src 'self'" in r.headers["content-security-policy"]
    assert "window.Validate" in r.text


def test_both_pages_load_validate_js_before_their_page_scripts(client: TestClient) -> None:
    for page, script in PAGE_SCRIPTS.items():
        html = client.get(page).text
        assert html.index('src="/owner/validate.js"') < html.index(f'src="/owner/{script}"'), page


def test_every_primary_action_site_is_bound(client: TestClient) -> None:
    owner = client.get("/owner/owner.js").text
    platform = client.get("/owner/platform.js").text
    company = client.get("/owner/company.js").text
    shared = client.get("/owner/report-issue.js").text
    # Create, password, Zoho, SMTP, GitHub, bug-report Save; the issue dialog (SS-208) binds once
    # in report-issue.js, shared by both pages.
    assert owner.count("Validate.bind") >= 6
    assert shared.count("Validate.bind") == 1
    assert platform.count("Validate.bind") >= 8
    assert company.count("Validate.bind") >= 2  # Add provider, Save source
    # Set cap keeps its toast as the fallback for any path that still reaches submit.
    assert "Enter a cap in US dollars" in platform
