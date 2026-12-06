"""RED-07: the Zoho hosted payment page URLs can be overridden through
SOTTO_ZOHO_HOSTED_URLS_JSON; bad input falls back to the defaults and logs one line."""

from __future__ import annotations

import json
import logging

import pytest

from sotto_worker.cloud.repositories import companies
from sotto_worker.cloud.repositories.companies import (
    DEFAULT_ZOHO_HOSTED_URLS,
    load_zoho_hosted_urls,
)

NEW = "https://pay.example.com/scale"


def test_unset_or_empty_returns_defaults() -> None:
    assert load_zoho_hosted_urls(None) == DEFAULT_ZOHO_HOSTED_URLS
    assert load_zoho_hosted_urls("") == DEFAULT_ZOHO_HOSTED_URLS


def test_module_constant_matches_defaults_when_env_unset() -> None:
    assert set(companies.ZOHO_HOSTED_URLS) == {"SHIELD-STARTER", "SHIELD-GROWTH", "SHIELD-SCALE"}


def test_valid_https_entry_overrides_only_that_code() -> None:
    got = load_zoho_hosted_urls(json.dumps({"SHIELD-SCALE": NEW}))
    assert got["SHIELD-SCALE"] == NEW
    assert got["SHIELD-GROWTH"] == DEFAULT_ZOHO_HOSTED_URLS["SHIELD-GROWTH"]
    assert got["SHIELD-STARTER"] == DEFAULT_ZOHO_HOSTED_URLS["SHIELD-STARTER"]


def test_defaults_are_not_mutated() -> None:
    before = dict(DEFAULT_ZOHO_HOSTED_URLS)
    load_zoho_hosted_urls(json.dumps({"SHIELD-SCALE": NEW}))
    assert before == DEFAULT_ZOHO_HOSTED_URLS


@pytest.mark.parametrize("raw", ["{not json", "[1, 2]", '"text"', "42"])
def test_invalid_json_or_non_object_is_ignored_with_one_log_line(
    raw: str, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING):
        got = load_zoho_hosted_urls(raw)
    assert got == DEFAULT_ZOHO_HOSTED_URLS
    assert len(caplog.records) == 1
    assert raw not in caplog.text


def test_non_https_and_unknown_codes_are_ignored(caplog: pytest.LogCaptureFixture) -> None:
    raw = json.dumps(
        {
            "SHIELD-SCALE": "http://pay.example.com/scale",
            "SHIELD-GROWTH": "javascript:alert(1)",
            "SHIELD-STARTER": 5,
            "SHIELD-OTHER": NEW,
        }
    )
    with caplog.at_level(logging.WARNING):
        got = load_zoho_hosted_urls(raw)
    assert got == DEFAULT_ZOHO_HOSTED_URLS
    assert len(caplog.records) == 1
    assert "pay.example.com" not in caplog.text


def test_valid_entries_survive_next_to_invalid_ones() -> None:
    raw = json.dumps({"SHIELD-SCALE": NEW, "SHIELD-GROWTH": "http://x.example.com", "NOPE": NEW})
    got = load_zoho_hosted_urls(raw)
    assert got["SHIELD-SCALE"] == NEW
    assert got["SHIELD-GROWTH"] == DEFAULT_ZOHO_HOSTED_URLS["SHIELD-GROWTH"]
    assert "NOPE" not in got
