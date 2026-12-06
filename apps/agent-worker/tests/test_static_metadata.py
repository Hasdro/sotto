"""RED-07: static metadata (extension manifest, landing Scale card) matches the code."""

from __future__ import annotations

import json
import re
from pathlib import Path

from sotto_worker.cloud.repositories.companies import PLANS

ROOT = Path(__file__).resolve().parents[3]


def _app_version() -> str:
    text = (ROOT / "apps/app/lib/cloud.ts").read_text(encoding="utf-8")
    match = re.search(r'export const APP_VERSION = "([^"]+)"', text)
    assert match, "APP_VERSION not found in apps/app/lib/cloud.ts"
    return match.group(1)


def test_extension_manifest_matches_brand_and_app_version() -> None:
    manifest = json.loads((ROOT / "apps/extension/static/manifest.json").read_text("utf-8"))
    assert manifest["name"] == "AGN Sales Shield"
    assert manifest["action"]["default_title"] == "Open AGN Sales Shield"
    assert manifest["version"] == _app_version()


def test_landing_scale_card_matches_plan_seats() -> None:
    html = (ROOT / "apps/landing/index.html").read_text(encoding="utf-8")
    match = re.search(r'<li data-i18n="pricing\.scale\.seats">([^<]*)</li>', html)
    assert match, "Scale seats line not found"
    assert match.group(1) == f"Up to {PLANS['scale']['seats']} agents"
    assert "Unlimited agents" not in html


def test_landing_i18n_scale_seats_match_html_and_plan() -> None:
    html = (ROOT / "apps/landing/index.html").read_text(encoding="utf-8")
    html_text = re.search(r'<li data-i18n="pricing\.scale\.seats">([^<]*)</li>', html)
    assert html_text
    i18n = (ROOT / "apps/landing/i18n.js").read_text(encoding="utf-8")
    values = re.findall(r'"pricing\.scale\.seats":\s*"([^"]*)"', i18n)
    assert len(values) == 2, "expected one EN and one AR value"
    en, ar = values
    assert en == html_text.group(1)
    assert str(PLANS["scale"]["seats"]) in ar
