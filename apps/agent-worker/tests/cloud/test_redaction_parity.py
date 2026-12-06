"""Cross-stack redaction parity (RED-02): one canonical spec, one shared case file."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from sotto_worker.cloud.intelligence.store import scrub_intelligence_text
from sotto_worker.cloud.memory.redact import strip_personal_data
from sotto_worker.cloud.obs.log import is_blocked_key, redact_text

ROOT = Path(__file__).resolve().parents[4]
SCHEMA = ROOT / "packages" / "shared" / "schema"
CANONICAL = SCHEMA / "redaction.json"
COPIES = (
    ROOT / "apps" / "desktop" / "redaction.json",
    ROOT / "apps" / "agent-worker" / "sotto_worker" / "cloud" / "redaction.json",
)
CASES = json.loads((SCHEMA / "redaction-cases.json").read_text("utf-8"))


@pytest.mark.parametrize("copy", COPIES, ids=lambda p: p.parent.name)
def test_generated_copy_is_byte_identical(copy: Path) -> None:
    assert copy.read_bytes() == CANONICAL.read_bytes(), "run `pnpm gen`"


@pytest.mark.parametrize("case", CASES["log"], ids=lambda c: c["input"][:30])
def test_log_profile(case: dict[str, str]) -> None:
    assert redact_text(case["input"]) == case["expected"]


@pytest.mark.parametrize("case", CASES["pii"], ids=lambda c: c["input"][:30])
def test_pii_profile(case: dict[str, str]) -> None:
    assert scrub_intelligence_text(case["input"]) == case["expected"]
    assert strip_personal_data(case["input"]) == case["expected"]


def test_blocked_keys() -> None:
    for key in CASES["blocked_keys"]["blocked"]:
        assert is_blocked_key(key), key
    for key in CASES["blocked_keys"]["allowed"]:
        assert not is_blocked_key(key), key


def test_spec_lists_are_used_in_full() -> None:
    spec = json.loads(CANONICAL.read_text("utf-8"))
    for key in spec["blocked_keys"]:
        assert is_blocked_key(key)
    for sub in spec["blocked_substrings"]:
        assert is_blocked_key(f"x_{sub}_y")
