"""SS-311: the setup guide's Fix links are real routes and the company status uses plan words."""

from __future__ import annotations

import re
from pathlib import Path

from sotto_worker.cloud.owner import setup as owner_setup
from sotto_worker.cloud.store import CloudStore
from tests.cloud.conftest import SignUp

OWNER_DIR = Path(owner_setup.__file__).parent
STANDALONE_PAGES = {"/owner/logs.html", "/owner/local-models.html"}


def _console_views() -> set[str]:
    html = (OWNER_DIR / "index.html").read_text(encoding="utf-8")
    return set(re.findall(r'<button type="button" data-view="([a-z]+)"', html))


def _steps(store: CloudStore) -> dict[str, dict[str, object]]:
    return {str(s["id"]): s for s in owner_setup.owner_setup_steps(store)}


def test_every_fix_href_is_a_console_view_or_a_real_page(store: CloudStore) -> None:
    views = _console_views()
    assert {"providers", "companies"} <= views
    for step in owner_setup.owner_setup_steps(store):
        href = step.get("fix_href")
        if href is None:
            continue
        m = re.fullmatch(r"/owner#v-([a-z]+)", str(href))
        assert m is not None or href in STANDALONE_PAGES, f"{step['id']}: {href}"
        if m is not None:
            assert m.group(1) in views, f"{step['id']}: unknown view {href}"


def test_providers_and_companies_fix_links_name_their_views(store: CloudStore) -> None:
    steps = _steps(store)
    assert steps["providers"]["fix_href"] == "/owner#v-providers"
    assert steps["companies"]["fix_href"] == "/owner#v-companies"


def test_card_without_a_failure_state_has_no_fix_link(store: CloudStore) -> None:
    local = _steps(store)["local_models"]
    assert local["ok"] is True
    assert "fix_href" not in local


def test_company_status_uses_the_plan_word_not_active(store: CloudStore, sign_up: SignUp) -> None:
    assert _steps(store)["companies"]["status"] == "Companies: none yet"
    sign_up("Alpha Co", "admin@alpha.test")
    status = str(_steps(store)["companies"]["status"])
    assert "Trial" in status
    assert "active" not in status.lower()
