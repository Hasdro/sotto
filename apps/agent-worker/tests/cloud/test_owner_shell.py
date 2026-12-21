"""SS-208: one shared standalone-page shell, one serving mechanism, one Report-an-issue dialog."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.app import FONT_DIR

OWNER_DIR = FONT_DIR.parent

# Every page URL the owner console links to, with the API it loads (cookie auth is checked there).
PAGES = {
    "/owner/setup.html": ("setup.js", "/api/owner/setup"),
    "/owner/logs.html": ("logs.js", "/api/owner/logs"),
    "/owner/local-models.html": ("local-models.js", "/api/owner/local-models"),
    "/owner/memory": ("memory.js", "/api/owner/memory"),
    "/owner/coach.html": ("coach.js", "/api/owner/coach/companies"),
}


@pytest.mark.parametrize("path", sorted(PAGES))
def test_page_answers_with_owner_csp_and_loads_the_shared_shell(
    owner: TestClient, path: str
) -> None:
    script, _api = PAGES[path]
    r = owner.get(path)
    assert r.status_code == 200
    assert "script-src 'self'" in r.headers["content-security-policy"]
    assert r.headers["cache-control"] == "no-store"
    html = r.text
    assert 'href="/owner/favicon.svg"' in html
    assert 'href="/owner/fonts.css"' in html
    assert 'id="owner-shell"' in html
    # Shell first, so its skeleton exists before the page script runs.
    assert html.index('src="/owner/shell.js"') < html.index(f'src="/owner/{script}"')
    # The back link and header come from shell.js, never from the page.
    assert "Back to Owner Console" not in html
    assert "← Owner console" not in html


@pytest.mark.parametrize("path", sorted(PAGES))
def test_page_api_needs_the_owner_cookie(owner: TestClient, path: str) -> None:
    _script, api = PAGES[path]
    assert owner.get(api).status_code == 200
    anon = TestClient(owner.app, base_url=str(owner.base_url))
    assert anon.get(api).status_code in (401, 403)


def test_every_page_script_and_shared_file_is_served(owner: TestClient) -> None:
    for name in (
        "shell.js",
        "report-issue.js",
        "collapsible.js",
        "memory.js",
        "memory.html",
        "coach.js",
        "coach.html",
        "setup.js",
        "logs.js",
        "local-models.js",
    ):
        r = owner.get(f"/owner/{name}")
        assert r.status_code == 200, name
        assert "script-src 'self'" in r.headers["content-security-policy"], name


def test_scripts_are_served_by_the_allowlist_only(owner: TestClient) -> None:
    # One mechanism (owner_page): coach.js and memory.js carry the same headers as the others.
    types = {
        owner.get(f"/owner/{n}").headers["content-type"]
        for n in ("coach.js", "memory.js", "setup.js", "logs.js")
    }
    assert len(types) == 1


def test_memory_url_is_unchanged_and_the_alias_is_not_a_second_file(owner: TestClient) -> None:
    assert owner.get("/owner/memory").text == owner.get("/owner/memory.html").text


def test_no_per_module_page_routes_remain() -> None:
    for name in ("coach.py", "memory.py"):
        src = (OWNER_DIR / name).read_text()
        assert "FileResponse" not in src, name
        assert "OWNER_DIR" not in src, name


def test_shell_markup_lives_in_one_file() -> None:
    shell = (OWNER_DIR / "shell.js").read_text()
    assert "← Owner console" in shell
    for page in ("setup", "logs", "local-models", "memory", "coach"):
        html = (OWNER_DIR / f"{page}.html").read_text()
        assert 'id="owner-shell"' in html, page
        assert 'data-title="' in html, page
        assert "<h1" not in html, page


def test_report_issue_dialog_is_defined_once() -> None:
    module = (OWNER_DIR / "report-issue.js").read_text()
    assert module.count('id: "issueDialog"') == 1
    assert "/api/owner/github/issues" in module
    # RED-03: the upload is shared.js's attachIssueShot, which the dialog calls.
    assert "attachIssueShot(" in module
    assert "/api/owner/issue-attachments" in (OWNER_DIR / "shared.js").read_text()
    for name in ("index.html", "company.html", "owner.js", "company.js"):
        text = (OWNER_DIR / name).read_text()
        assert 'id="issueDialog"' not in text, name
        assert "/api/owner/github/issues" not in text, name
        assert "/api/owner/issue-attachments" not in text, name
        assert "issueShotUrl" not in text, name


def test_both_console_pages_load_report_issue_before_their_scripts(owner: TestClient) -> None:
    for page, script in {"/owner": "owner.js", "/owner/company.html": "company.js"}.items():
        html = owner.get(page).text
        assert html.index('src="/owner/report-issue.js"') < html.index(f'src="/owner/{script}"')
        assert html.index('src="/owner/validate.js"') < html.index('src="/owner/report-issue.js"')


def test_report_issue_posts_the_same_contract() -> None:
    module = (OWNER_DIR / "report-issue.js").read_text()
    body = re.search(r'"/api/owner/github/issues",\s*\{(.*?)\n\s{4}\}\);', module, re.S)
    assert body, "POST call missing"
    for field in ("title", "body", "page_url", "screenshot_url"):
        assert field in body.group(1)
    # RED-03: the screenshot upload is shared.js's attachIssueShot, which the dialog calls.
    assert "attachIssueShot(file)" in module
    assert 'fetch("/api/owner/issue-attachments"' in (OWNER_DIR / "shared.js").read_text()


def test_report_issue_js_path_exists_on_disk() -> None:
    assert Path(OWNER_DIR / "report-issue.js").is_file()
    assert Path(OWNER_DIR / "shell.js").is_file()
