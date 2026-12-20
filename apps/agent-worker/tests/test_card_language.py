"""Card language checks: banned words/phrases, natural holding lines, and reading level (D-166)."""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import pytest
import yaml

from replay.quality import (
    QUALITY_COHERENCE_MIN,
    QUALITY_PASS_RATE_MIN,
    QualityReport,
    judge_card_stub,
)
from replay.readability import (
    MAX_AVG_WORD_LEN_EN,
    MAX_AVG_WORDS_PER_SENTENCE,
    MAX_COMPLEX_WORD_RATIO_EN,
    MAX_FK_GRADE_EN,
    MAX_LONG_WORD_RATIO_AR,
    MAX_SENTENCES,
    MAX_WORDS,
    BannedLanguage,
    check_reading_level,
    count_syllables_en,
    detect_language,
    extract_prompt_card_examples,
    find_banned_hits,
    load_banned_language,
    load_holding_lines,
    split_sentences,
)
from replay.synthetic import LatencyProfile, replay_synthetic
from sotto_worker.pipeline.session import CallSession
from sotto_worker.pipeline.verdict import MAX_CARD_WORDS
from sotto_worker.protocol import CardMessage
from sotto_worker.runtime import DEMO, SEED
from sotto_worker.scenarios import load_all
from tests.conftest import REPO_ROOT

# Openings of the retired canned holding lines (EN and both AR variants), D-166.
CANNED_HOLDING_SUBSTRINGS = (
    "Good question. Let me confirm",
    "سؤال ممتاز. خلّيني أتأكد",
    "سؤال جيد. دعني أتأكد",
)


def _split_prompt(path: Path) -> tuple[dict[str, Any], str]:
    text = path.read_text(encoding="utf-8")
    _, front, body = text.split("---\n", 2)
    meta = yaml.safe_load(front)
    assert isinstance(meta, dict)
    return meta, body


def test_tone_defaults_seed_has_en_and_ar_banned_phrases_and_words() -> None:
    raw = yaml.safe_load((SEED / "cards" / "tone_defaults.yaml").read_text(encoding="utf-8"))
    assert raw["version"] >= 2
    assert raw["default_tone"] == "casual"
    assert raw["how_we_talk_max_chars"] == 200

    banned = load_banned_language(SEED)
    assert len(banned.phrases_en) >= 15
    assert len(banned.phrases_ar) >= 10
    assert len(banned.words_en) >= 30
    assert len(banned.words_ar) >= 8

    for phrase in ("As an AI", "I hope this helps", "Certainly", "Great question", "Good question"):
        assert phrase in banned.phrases_en
    for word in ("leverage", "utilize", "synergy", "paradigm", "streamline", "facilitate"):
        assert word in banned.words_en
    for ar_phrase in ("بصفتي ذكاءً اصطناعياً", "آمل أن يساعدك هذا", "سؤال ممتاز"):
        assert ar_phrase in banned.phrases_ar
    for ar_word in ("بموجب", "منظومة", "حوكمة"):
        assert ar_word in banned.words_ar


def test_holding_lines_and_company_seeds_are_natural_and_pass_checks() -> None:
    variants = load_holding_lines(SEED)
    assert len(variants["en"]) >= 4
    assert len(variants["ar"]) >= 4
    assert variants["en"][0] == "I'm not sure. Let me check and tell you."
    assert variants["ar"][0] == "ما أنا متأكد. خلّني أتأكد وأرجع لك."

    for rel in ("company/default.yaml", "demo/company.yaml"):
        cfg = yaml.safe_load((SEED / rel).read_text(encoding="utf-8"))
        hl = cfg["holding_line"]
        assert hl["en"] == variants["en"][0], rel
        assert hl["ar"] == variants["ar"][0], rel

    all_lines: list[tuple[str, str]] = [
        *[("holding_lines.yaml:en", line) for line in variants["en"]],
        *[("holding_lines.yaml:ar", line) for line in variants["ar"]],
    ]
    for source, line in all_lines:
        for canned in CANNED_HOLDING_SUBSTRINGS:
            assert canned.casefold() not in line.casefold(), f"{source}: {line!r}"
        hits = find_banned_hits(line)
        assert hits == [], f"{source} hit banned {hits}: {line!r}"
        res = check_reading_level(line, max_words=12)
        assert res.passed, f"{source} failed readability ({res.issues}): {line!r}"
        assert res.sentence_count <= MAX_SENTENCES


def test_seed_prompt_versions_and_extracted_card_examples_pass_checks() -> None:
    expected_versions = {
        "suggest.md": 10,
        "policy_watch.md": 2,
        "playbook_bootstrap.md": 2,
        "quality_judge.md": 2,
    }
    for filename, min_version in expected_versions.items():
        meta, _ = _split_prompt(SEED / "prompts" / filename)
        assert meta["version"] >= min_version, f"{filename}: got v{meta['version']}"

    extracted: list[tuple[str, str]] = []
    for path in sorted((SEED / "prompts").glob("*.md")):
        if path.name == "README.md":
            continue
        _, body = _split_prompt(path)
        for example in extract_prompt_card_examples(body):
            extracted.append((path.name, example))

    en_examples = [ex for _, ex in extracted if detect_language(ex) == "en"]
    ar_examples = [ex for _, ex in extracted if detect_language(ex) == "ar"]
    assert len(en_examples) >= 2, f"expected >= 2 EN prompt examples, got {en_examples}"
    assert len(ar_examples) >= 1, f"expected >= 1 AR prompt example, got {ar_examples}"

    for filename, example in extracted:
        hits = find_banned_hits(example)
        assert hits == [], f"{filename} example hit banned {hits}: {example!r}"
        res = check_reading_level(example, max_words=MAX_CARD_WORDS)
        assert res.passed, f"{filename} example failed readability ({res.issues}): {example!r}"


def test_valid_card_fixtures_pass_banned_and_reading_level_checks() -> None:
    fixtures_dir = REPO_ROOT / "packages" / "shared" / "fixtures" / "cards" / "valid"
    fixture_files = sorted(fixtures_dir.glob("*.json"))
    assert fixture_files, "expected valid card fixtures"

    for path in fixture_files:
        payload = json.loads(path.read_text(encoding="utf-8"))
        delta = str(payload.get("delta", "")).strip()
        assert delta, path.name
        hits = find_banned_hits(delta)
        assert hits == [], f"{path.name} hit banned {hits}: {delta!r}"
        res = check_reading_level(delta)
        assert res.passed, f"{path.name} failed readability ({res.issues}): {delta!r}"


async def test_synthetic_replay_generated_cards_pass_banned_and_reading_level(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    emitted: list[CardMessage] = []
    orig_init = CallSession.__init__

    def _wrapping_init(self: CallSession, *args: Any, **kwargs: Any) -> None:
        orig_on_card: Callable[[CardMessage], Awaitable[None]] = kwargs["on_card"]

        async def _capture(card: CardMessage) -> None:
            emitted.append(card)
            await orig_on_card(card)

        kwargs["on_card"] = _capture
        orig_init(self, *args, **kwargs)

    monkeypatch.setattr(CallSession, "__init__", _wrapping_init)
    report = await replay_synthetic(load_all(DEMO / "calls"), LatencyProfile(seed=42))
    assert report.passed, report.unmet_expectations
    assert report.quality.pass_rate >= QUALITY_PASS_RATE_MIN
    assert report.quality.mean_coherence >= QUALITY_COHERENCE_MIN

    by_id: dict[str, list[CardMessage]] = {}
    for msg in emitted:
        by_id.setdefault(msg.card_id, []).append(msg)

    checked = 0
    banned_failures: list[str] = []
    readability_failures: list[str] = []
    for cid, chunks in by_id.items():
        first = chunks[0]
        source = first.source
        if source not in ("ai", "backup", "holding"):
            continue
        text = "".join(c.delta for c in chunks).strip()
        if not text:
            continue
        checked += 1
        hits = find_banned_hits(text)
        if hits:
            banned_failures.append(f"[{source} {cid}] banned {hits}: {text!r}")
        if first.type == "warning":
            continue
        res = check_reading_level(text, max_words=MAX_WORDS)
        if not res.passed:
            readability_failures.append(f"[{source} {cid}] {res.issues}: {text!r}")

    assert checked >= 5, "expected synthetic replay to emit AI/backup/holding cards"
    assert banned_failures == [], "\n".join(banned_failures)
    assert readability_failures == [], "\n".join(readability_failures)


def test_no_canned_holding_line_remains_in_seeds_landing_or_docs() -> None:
    scan_paths: list[Path] = [
        *sorted(SEED.rglob("*.yaml")),
        *sorted(SEED.rglob("*.yml")),
        *sorted(SEED.rglob("*.md")),
        REPO_ROOT / "apps" / "landing" / "index.html",
        REPO_ROOT / "apps" / "landing" / "i18n.js",
        REPO_ROOT / "docs" / "RUN-ON-MAC.md",
        REPO_ROOT / "docs" / "REQUIREMENTS.md",  # R2 step 3 (D-166)
    ]
    violations: list[str] = []
    for path in scan_paths:
        content = path.read_text(encoding="utf-8")
        low = content.casefold()
        for canned in CANNED_HOLDING_SUBSTRINGS:
            if canned.casefold() in low:
                violations.append(f"{path.relative_to(REPO_ROOT)} contains {canned!r}")
    assert violations == [], "\n".join(violations)


def test_negative_banned_language_and_readability_cases_fail() -> None:
    # 1. AI cliché + stiff polite + jargon words
    ai_jargon = "As an AI, I hope this helps. Certainly, kindly leverage our holistic paradigm."
    hits = find_banned_hits(ai_jargon)
    expected_ai = (
        "As an AI",
        "I hope this helps",
        "Certainly",
        "Kindly",
        "leverage",
        "holistic",
        "paradigm",
    )
    for expected in expected_ai:
        assert any(h.casefold() == expected.casefold() for h in hits), (expected, hits)

    # 2. Canned holding line + great question opener
    canned = "Great question! Let me confirm that and send it to you today."
    canned_hits = find_banned_hits(canned)
    assert any(h.casefold() == "great question" for h in canned_hits)
    assert any(h.casefold() == "let me confirm that and send it to you today" for h in canned_hits)

    # 3. Arabic banned phrase and jargon word (with and without diacritics)
    ar_hits = find_banned_hits("سؤال ممتاز. بموجب هذه المنظومة الاستراتيجية، أفهمك تماما.")
    assert any("سؤال ممتاز" in h for h in ar_hits)
    assert any("بموجب" in h for h in ar_hits)
    assert any("منظومة" in h for h in ar_hits)
    assert any(h == "أفهمك تماماً" for h in ar_hits)

    # 4. 3-sentence card fails MAX_SENTENCES
    three_sent = check_reading_level("We ship fast. It takes two days. Want to start?")
    assert not three_sent.passed
    assert three_sent.sentence_count == 3
    assert any("sentences" in issue for issue in three_sent.issues)

    # 5. 25-word card fails MAX_WORDS
    twenty_five = check_reading_level(
        "We can set up your whole sales team in two days and show each person "
        "how to use every tool on their live phone calls."
    )
    assert not twenty_five.passed
    assert twenty_five.word_count == 25
    assert any("words >" in issue for issue in twenty_five.issues)

    # 6. High-grade corporate jargon card fails FK grade, complex-word ratio, and avg word length
    jargon = check_reading_level(
        "Comprehensive implementation facilitates organizational optimization "
        "through transformative methodology."
    )
    assert not jargon.passed
    assert jargon.fk_grade is not None
    assert jargon.fk_grade > MAX_FK_GRADE_EN
    assert jargon.complex_word_ratio > MAX_COMPLEX_WORD_RATIO_EN
    assert jargon.avg_word_len > MAX_AVG_WORD_LEN_EN

    # 7. Overly long Arabic words fail MAX_LONG_WORD_RATIO_AR
    dense_ar = check_reading_level("استراتيجياتنا المؤسسية للاستمرارية التشغيلية والتكاملية.")
    assert dense_ar.language == "ar"
    assert not dense_ar.passed
    assert dense_ar.complex_word_ratio > MAX_LONG_WORD_RATIO_AR


def test_readability_helpers_and_quality_stub_integration() -> None:
    # Empty text & punctuation-only edge cases
    assert find_banned_hits("   ") == []
    empty_res = check_reading_level("   ")
    assert not empty_res.passed
    assert empty_res.issues == ("empty text",)
    assert split_sentences("   ") == []
    assert len(split_sentences("Video tours run daily 10:00-20:00. Want today's slot?")) == 2
    assert len(split_sentences("Units start at 1.9M AED. Want details?")) == 2
    assert count_syllables_en("123") == 0
    assert count_syllables_en("cat") == 1
    assert count_syllables_en("confirmed") == 2
    assert count_syllables_en("quotes") == 1
    assert count_syllables_en("simple") == 2
    assert count_syllables_en("leverage") == 3
    assert count_syllables_en("video") == 3
    assert detect_language("We support CRM and API.") == "en"
    assert detect_language("نعم، ندعم CRM و API اليوم.") == "ar"
    assert check_reading_level("12345").passed

    # Custom BannedLanguage with blanks and whole-word boundary check ("utilize" != "reutilize"?)
    custom = BannedLanguage(
        phrases_en=("", "great question"),
        phrases_ar=(),
        words_en=("", "synergy"),
        words_ar=(),
    )
    assert find_banned_hits("Great question, we build synergy.", custom) == [
        "great question",
        "synergy",
    ]

    # Example extractor ignores placeholders and keeps real lines
    sample_prompt = (
        "- `SAY: <spoken line, max 18 words>`\n"
        "SAY: {{company.name}} ships today.\n"
        "SAY:   \n"
        "SAY: We can send it today.\n"
        "- TIP: Ask when they want to start.\n"
    )
    assert extract_prompt_card_examples(sample_prompt) == [
        "We can send it today.",
        "Ask when they want to start.",
    ]

    # quality.py judge_card_stub integrates seed banned words + readability_ok
    jargon_score = judge_card_stub(
        card_id="q1",
        card_text="We leverage synergy to streamline your workflow.",
        turn_text="How does it work?",
        history=["customer: How does it work?"],
    )
    assert jargon_score.banned_hit is True
    assert jargon_score.passed_hard_checks is False
    assert jargon_score.readability_ok is False
    assert "leverage" in jargon_score.reason

    custom_ban_score = judge_card_stub(
        card_id="q2",
        card_text="CustomForbidden opener here.",
        turn_text="Question?",
        banned=("CustomForbidden",),
    )
    assert custom_ban_score.banned_hit is True

    plain_score = judge_card_stub(
        card_id="q3",
        card_text="We can set it up in two days. Want a quick demo?",
        turn_text="How fast is setup?",
        history=["customer: How fast is setup?"],
    )
    assert plain_score.passed_hard_checks is True
    assert plain_score.readability_ok is True

    report = QualityReport(scores=[plain_score, jargon_score])
    assert report.readability_pass_rate == pytest.approx(0.5)
    assert QualityReport().readability_pass_rate == 1.0
    assert MAX_AVG_WORDS_PER_SENTENCE == 14.0
