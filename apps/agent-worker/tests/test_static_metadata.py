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
