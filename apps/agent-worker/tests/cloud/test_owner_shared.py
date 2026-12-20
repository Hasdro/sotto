"""RED-03: the owner console helpers ($, h, toast, api, attachIssueShot) live in one module."""

from __future__ import annotations

import re

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.app import FONT_DIR, OWNER_CSP

OWNER_DIR = FONT_DIR.parent
SHARED_TAG = '<script type="module" src="/owner/shared.js"></script>'
# page -> every other script it loads, in document order: the shared classic scripts (format,
# collapsible, confirm, selector, savebar, validate, report-issue, datacentres, audit-view, plans,
# labels, shell, override) and the page scripts. All of them use the shared helpers, so shared.js
# comes first.
PAGES = {
    "index.html": [
        "format.js",
        "collapsible.js",
        "confirm.js",
        "selector.js",
        "savebar.js",
        "validate.js",
        "report-issue.js",
        "datacentres.js",
        "audit-view.js",
        "plans.js",
        "labels.js",
        "owner.js",
        "platform.js",
    ],
    "company.html": [
        "format.js",
        "collapsible.js",
        "confirm.js",
        "selector.js",
        "savebar.js",
        "validate.js",
        "report-issue.js",
        "audit-view.js",
        "plans.js",
        "labels.js",
        "company.js",
    ],
    "logs.html": [
        "format.js",
        "shell.js",
        "collapsible.js",
        "selector.js",
        "override.js",
        "logs.js",
    ],
    "local-models.html": [
        "format.js",
        "shell.js",
        "collapsible.js",
        "selector.js",
        "override.js",
        "local-models.js",
    ],
    "coach.html": ["format.js", "shell.js", "collapsible.js", "savebar.js", "coach.js"],
    "setup.html": ["format.js", "shell.js", "collapsible.js", "setup.js"],
    "memory.html": ["format.js", "shell.js", "collapsible.js", "memory.js"],
    "glossary.html": ["format.js", "shell.js"],
}
PAGE_SCRIPTS = sorted({s for scripts in PAGES.values() for s in scripts})


def test_shared_js_is_served_as_javascript_under_the_owner_csp(client: TestClient) -> None:
    r = client.get("/owner/shared.js")
    assert r.status_code == 200
    assert "javascript" in r.headers["content-type"]
    assert r.headers["content-security-policy"] == OWNER_CSP
    assert "script-src 'self'" in OWNER_CSP


def test_shared_js_exports_the_five_helpers_and_publishes_them_globally() -> None:
    src = (OWNER_DIR / "shared.js").read_text()
    exported = re.search(r"export\s*\{([^}]*)\}", src)
    assert exported
    assert {n.strip() for n in exported.group(1).split(",")} == {
        "$",
        "h",
        "toast",
        "api",
        "attachIssueShot",
    }
    assert "globalThis" in src
    assert "/api/owner/issue-attachments" in src


@pytest.mark.parametrize("page", sorted(PAGES))
def test_every_owner_page_loads_shared_js_before_its_other_scripts(page: str) -> None:
    html = (OWNER_DIR / page).read_text()
    assert html.count(SHARED_TAG) == 1
    shared_at = html.index(SHARED_TAG)
    for script in PAGES[page]:
        assert html.index(f'src="/owner/{script}"') > shared_at
    # PAGES is the page's real script list: nothing loads before shared.js unchecked.
    loaded = re.findall(r'<script\b[^>]*\bsrc="/owner/([^"]+)"', html)
    assert loaded == ["shared.js", *PAGES[page]]


@pytest.mark.parametrize("script", PAGE_SCRIPTS)
def test_no_page_script_defines_its_own_helpers(script: str) -> None:
    src = (OWNER_DIR / script).read_text()
    for name in ("h", "toast", "api", "attachIssueShot"):
        assert not re.search(rf"\b(?:function|const|let|var)\s+{name}\b", src), (script, name)
    assert not re.search(r"\b(?:const|let|var)\s+\$\s*=", src), script
    assert "/api/owner/issue-attachments" not in src


def test_exactly_one_definition_of_each_helper_under_owner() -> None:
    for name in ("h", "toast", "api", "attachIssueShot"):
        pattern = re.compile(rf"\b(?:async\s+)?function\s+{name}\b")
        hits = [p.name for p in OWNER_DIR.glob("*.js") if pattern.search(p.read_text())]
        assert hits == ["shared.js"], (name, hits)
