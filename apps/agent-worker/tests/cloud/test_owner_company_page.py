"""SS-308: company page plan list is single-sourced and size-ordered; audit helpers served."""

from __future__ import annotations

import re

from starlette.testclient import TestClient

from sotto_worker.cloud.store import PLANS


def _company_plans(client: TestClient) -> list[dict[str, int | str]]:
    js = client.get("/owner/plans.js").text
    m = re.search(r"const OWNER_PLANS = \[(.*?)\n\];", js, re.DOTALL)
    assert m is not None, "plans.js must define OWNER_PLANS once"
    return [
        {"id": i, "seats": int(se), "minutes": int(mi), "days": int(d) if d else 0}
        for i, se, mi, d in re.findall(
            r'\{ id: "(\w+)", seats: (\d+), minutes: (\d+)(?:, days: (\d+))? \}', m.group(1)
        )
    ]


def test_company_plan_list_matches_the_server_plans(client: TestClient) -> None:
    plans = _company_plans(client)
    assert len(plans) == len(PLANS)
    assert {p["id"] for p in plans} == set(PLANS)
    for p in plans:
        assert p["seats"] == PLANS[str(p["id"])]["seats"], p["id"]
        assert p["minutes"] == PLANS[str(p["id"])]["minutes"], p["id"]
        assert p["days"] == PLANS[str(p["id"])].get("days", 0), p["id"]


def test_company_plan_list_is_ordered_by_size(client: TestClient) -> None:
    plans = _company_plans(client)
    sizes = [(p["seats"], p["minutes"]) for p in plans]
    assert sizes == sorted(sizes)


def test_plan_ids_are_written_once_across_the_owner_scripts(client: TestClient) -> None:
    for name in ("plans.js", "company.js", "owner.js", "platform.js"):
        count = len(re.findall(r'"starter"', client.get(f"/owner/{name}").text))
        assert count == (1 if name == "plans.js" else 0), name


def test_pages_load_plans_js_and_have_no_hardcoded_plan_options(client: TestClient) -> None:
    for page, script in {"/owner": "owner.js", "/owner/company.html": "company.js"}.items():
        html = client.get(page).text
        assert html.index('src="/owner/plans.js"') < html.index(f'src="/owner/{script}"'), page
        assert not re.search(r"<select id=\"(nPlan|fPlan)\">\s*<option", html)
    assert 'id="nPlan"' in client.get("/owner").text


def test_index_loads_audit_view_before_owner_js_and_owner_js_has_no_copies(
    client: TestClient,
) -> None:
    html = client.get("/owner").text
    assert html.index('src="/owner/audit-view.js"') < html.index('src="/owner/owner.js"')
    js = client.get("/owner/owner.js").text
    for fn in ("maskIp", "auditIpCell", "auditDetailCell", "auditHideLabel", "humaneEpochs"):
        assert not re.search(rf"function {fn}\b", js), fn


def test_audit_view_js_is_served_and_loaded_by_the_company_page(client: TestClient) -> None:
    r = client.get("/owner/audit-view.js")
    assert r.status_code == 200
    assert "script-src 'self'" in r.headers["content-security-policy"]
    assert "window.AuditView" in r.text
    html = client.get("/owner/company.html").text
    assert html.index('src="/owner/audit-view.js"') < html.index('src="/owner/company.js"')


def test_company_page_has_one_navigation_with_the_renamed_section(client: TestClient) -> None:
    html = client.get("/owner/company.html").text
    assert "Live AI &amp; Engine (company overrides)" in html
    assert html.count('href="#sec-engine"') == 1
