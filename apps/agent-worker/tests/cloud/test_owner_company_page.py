"""SS-308: company page plan list is single-sourced and size-ordered; audit helpers served."""

from __future__ import annotations

import re

from starlette.testclient import TestClient

from sotto_worker.cloud.store import PLANS


def _company_plans(js: str) -> list[dict[str, int | str]]:
    m = re.search(r"const COMPANY_PLANS = \[(.*?)\n\];", js, re.DOTALL)
    assert m is not None, "company.js must define COMPANY_PLANS once"
    return [
        {"id": i, "seats": int(se), "minutes": int(mi)}
        for i, se, mi in re.findall(r'\{ id: "(\w+)", seats: (\d+), minutes: (\d+) \}', m.group(1))
    ]


def test_company_plan_list_matches_the_server_plans(client: TestClient) -> None:
    js = client.get("/owner/company.js").text
    plans = _company_plans(js)
    assert len(plans) == len(PLANS)
    assert {p["id"] for p in plans} == set(PLANS)
    for p in plans:
        assert p["seats"] == PLANS[str(p["id"])]["seats"], p["id"]
        assert p["minutes"] == PLANS[str(p["id"])]["minutes"], p["id"]


def test_company_plan_list_is_ordered_by_size(client: TestClient) -> None:
    plans = _company_plans(client.get("/owner/company.js").text)
    sizes = [(p["seats"], p["minutes"]) for p in plans]
    assert sizes == sorted(sizes)


def test_plan_ids_are_written_once_in_company_js(client: TestClient) -> None:
    js = client.get("/owner/company.js").text
    assert len(re.findall(r'"starter"', js)) == 1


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
