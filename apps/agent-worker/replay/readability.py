"""Pure-Python banned-language and reading-level checks for suggestion cards (D-166).

Reads banned phrases and words from `seed/cards/tone_defaults.yaml` and holding-line variants
from `seed/cards/holding_lines.yaml`. Uses Python stdlib + PyYAML only (zero extra dependencies).
"""

from __future__ import annotations

import functools
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import yaml

from sotto_worker.pipeline.verdict import split_why
from sotto_worker.runtime import SEED

MAX_SENTENCES = 2
MAX_WORDS = 20
MAX_AVG_WORDS_PER_SENTENCE = 14.0
MAX_FK_GRADE_EN = 8.0
MAX_COMPLEX_WORD_RATIO_EN = 0.20
MAX_AVG_WORD_LEN_EN = 5.5
MAX_LONG_WORD_RATIO_AR = 0.25
MAX_AR_WORD_LETTERS = 7

_AR_DIACRITICS = re.compile(r"[\u064B-\u065F\u0670\u0640]")
_AR_WORD = re.compile(r"[\u0621-\u064A\u0671-\u06D3]+")
_EN_WORD = re.compile(r"(?<![0-9A-Za-z])[A-Za-z]+(?:'[A-Za-z]+)?(?![0-9A-Za-z])")
_SENTENCE_SPLIT = re.compile(r"(?:\.+(?=\s|$)|[!\?\u061F]+|\n+)(?:\s+|$)")
_EXAMPLE_LINE = re.compile(r"^\s*(?:[-*]\s+)?`?(?:SAY|TIP|WARNING|ANSWER):\s*(.+?)`?\s*$")
_WORD_BOUNDARY_PREFIX = r"(?<![0-9A-Za-z_\u0600-\u06FF])"
_WORD_BOUNDARY_SUFFIX = r"(?![0-9A-Za-z_\u0600-\u06FF])"
_AR_CLITIC_PREFIX = (
    r"(?:[\u0648\u0641\u0628\u0643\u0644]?\u0627\u0644|[\u0648\u0641\u0628\u0643\u0644])?"
)
_VOWEL_GROUPS = re.compile(r"[aeiouy]+")
_HIATUS = re.compile(r"(?<![tcsg])(?:ia|io|eo|ua|iu|ii)")

_TECH_TERMS: frozenset[str] = frozenset(
    {
        "android",
        "api",
        "cloud",
        "crm",
        "erp",
        "faq",
        "ios",
        "macos",
        "roi",
        "saas",
        "sla",
        "sso",
        "webhook",
        "whatsapp",
        "zoho",
    }
)


@dataclass(frozen=True)
class BannedLanguage:
    phrases_en: tuple[str, ...]
    phrases_ar: tuple[str, ...]
    words_en: tuple[str, ...]
    words_ar: tuple[str, ...]

    @property
    def all_phrases(self) -> tuple[str, ...]:
        return self.phrases_en + self.phrases_ar

    @property
    def all_words(self) -> tuple[str, ...]:
        return self.words_en + self.words_ar


@dataclass(frozen=True)
class ReadabilityResult:
    passed: bool
    language: Literal["en", "ar"]
    word_count: int
    sentence_count: int
    avg_words_per_sentence: float
    fk_grade: float | None
    complex_word_ratio: float
    avg_word_len: float
    issues: tuple[str, ...]


def _clean_tuple(raw: Any) -> tuple[str, ...]:
    if not isinstance(raw, list):
        return ()
    return tuple(cleaned for item in raw if (cleaned := str(item).strip()))


def _strip_ar_diacritics(text: str) -> str:
    return _AR_DIACRITICS.sub("", text)


def _normalize_ws(text: str) -> str:
    return " ".join(text.split())


@functools.lru_cache(maxsize=8)
def _load_banned_from_file(path: Path) -> BannedLanguage:
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    phrases = data.get("banned_phrases") or {}
    words = data.get("banned_words") or {}
    return BannedLanguage(
        phrases_en=_clean_tuple(phrases.get("en")),
        phrases_ar=_clean_tuple(phrases.get("ar")),
        words_en=_clean_tuple(words.get("en")),
        words_ar=_clean_tuple(words.get("ar")),
    )


def load_banned_language(seed_root: Path = SEED) -> BannedLanguage:
    """Load banned phrases and banned words (EN + AR) from `seed/cards/tone_defaults.yaml`."""
    return _load_banned_from_file((seed_root / "cards" / "tone_defaults.yaml").resolve())


def load_holding_lines(seed_root: Path = SEED) -> dict[str, tuple[str, ...]]:
    """Load EN and AR natural holding-line variants from `seed/cards/holding_lines.yaml`."""
    path = seed_root / "cards" / "holding_lines.yaml"
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    variants = data.get("variants") or {}
    return {
        "en": _clean_tuple(variants.get("en")),
        "ar": _clean_tuple(variants.get("ar")),
    }


def find_banned_hits(text: str, banned: BannedLanguage | None = None) -> list[str]:
    """Return every banned phrase or whole banned word found in `text` (case-insensitive)."""
    if not text.strip():
        return []
    rules = banned if banned is not None else load_banned_language()
    norm = _normalize_ws(text).casefold()
    norm_plain = _strip_ar_diacritics(norm)

    hits: list[str] = []
    seen: set[str] = set()

    for phrase in rules.all_phrases:
        needle = _normalize_ws(phrase).casefold()
        if not needle:
            continue
        needle_plain = _strip_ar_diacritics(needle)
        if (needle in norm or needle_plain in norm_plain) and needle not in seen:
            seen.add(needle)
            hits.append(phrase)

    for word in rules.all_words:
        token = word.strip().casefold()
        if not token or token in seen:
            continue
        token_plain = _strip_ar_diacritics(token)
        ar_prefix = _AR_CLITIC_PREFIX if _AR_WORD.search(token_plain) else ""
        pat_raw = re.compile(
            f"{_WORD_BOUNDARY_PREFIX}{ar_prefix}{re.escape(token)}{_WORD_BOUNDARY_SUFFIX}"
        )
        pat_plain = re.compile(
            f"{_WORD_BOUNDARY_PREFIX}{ar_prefix}{re.escape(token_plain)}{_WORD_BOUNDARY_SUFFIX}"
        )
        if pat_raw.search(norm) or pat_plain.search(norm_plain):
            seen.add(token)
            hits.append(word)

    return hits


def detect_language(text: str) -> Literal["en", "ar"]:
    """Detect whether card text is primarily Arabic or English, ignoring EN tech terms."""
    ar_words = _AR_WORD.findall(_strip_ar_diacritics(text))
    if not ar_words:
        return "en"
    en_non_tech = [
        tok
        for tok in _EN_WORD.findall(text)
        if not (len(tok) >= 2 and tok.isupper()) and tok.lower() not in _TECH_TERMS
    ]
    return "ar" if len(ar_words) >= len(en_non_tech) else "en"


def split_sentences(text: str) -> list[str]:
    """Split text into non-empty sentences without breaking on decimals such as 1.9M."""
    cleaned = text.strip()
    if not cleaned:
        return []
    parts = [part.strip() for part in _SENTENCE_SPLIT.split(cleaned)]
    return [part for part in parts if part and re.search(r"[0-9A-Za-z\u0621-\u064A]", part)]


def count_syllables_en(word: str) -> int:
    """Estimate English syllable count with a deterministic pure-Python heuristic."""
    stem = word.lower().removesuffix("'s")
    letters = re.sub(r"[^a-z]", "", stem)
    if not letters:
        return 0
    if len(letters) <= 3:
        return 1

    if (
        letters.endswith("ed")
        and len(letters) > 4
        and not re.search(r"[td]ed$", letters)
        and not re.search(r"[^aeiouy]led$", letters)
    ) or (
        letters.endswith("es")
        and len(letters) > 4
        and not re.search(r"(?:[sxz]|[cs]h|[cg]e)s$", letters)
        and not re.search(r"[^aeiouy]les$", letters)
    ):
        letters = letters[:-2]
    elif (
        letters.endswith("e")
        and not re.search(r"[^aeiouy]le$", letters)
        and not letters.endswith(("ee", "ye", "oe"))
    ):
        letters = letters[:-1]

    letters = re.sub(r"^y(?=[aeiou])", "", letters)
    letters = re.sub(r"qu(?=[aeiouy])", "q", letters)

    count = len(_VOWEL_GROUPS.findall(letters)) + len(_HIATUS.findall(letters))
    return max(1, count)


def _is_tech_or_proper(token: str, *, is_sentence_start: bool) -> bool:
    if len(token) >= 2 and token.isupper():
        return True
    base = token.lower().removesuffix("'s")
    if base in _TECH_TERMS:
        return True
    return not is_sentence_start and token[0].isupper() and any(ch.islower() for ch in token)


def check_reading_level(text: str, *, max_words: int = MAX_WORDS) -> ReadabilityResult:
    """Check short-sentence and plain-word reading-level thresholds for EN or AR card text."""
    main, _why = split_why(text)
    cleaned = main.strip()
    if not cleaned:
        return ReadabilityResult(
            passed=False,
            language="en",
            word_count=0,
            sentence_count=0,
            avg_words_per_sentence=0.0,
            fk_grade=None,
            complex_word_ratio=0.0,
            avg_word_len=0.0,
            issues=("empty text",),
        )

    language = detect_language(cleaned)
    words = [w for w in cleaned.split() if w]
    word_count = len(words)
    sentences = split_sentences(cleaned)
    sentence_count = max(len(sentences), 1)
    avg_wps = round(word_count / sentence_count, 2)

    issues: list[str] = []
    if sentence_count > MAX_SENTENCES:
        issues.append(f"{sentence_count} sentences > {MAX_SENTENCES}")
    if word_count > max_words:
        issues.append(f"{word_count} words > {max_words}")
    if avg_wps > MAX_AVG_WORDS_PER_SENTENCE:
        issues.append(f"avg {avg_wps:.1f} words/sentence > {MAX_AVG_WORDS_PER_SENTENCE:.1f}")

    if language == "en":
        en_pairs: list[tuple[str, bool]] = []
        for sentence in sentences:
            for idx, tok in enumerate(_EN_WORD.findall(sentence)):
                en_pairs.append((tok, idx == 0))
        if en_pairs:
            total_en = len(en_pairs)
            syllables = sum(count_syllables_en(tok) for tok, _ in en_pairs)
            syl_per_word = syllables / total_en
            en_fk_grade = round(
                max(0.0, 0.39 * avg_wps + 11.8 * syl_per_word - 15.59),
                2,
            )
            fk_grade: float | None = en_fk_grade
            complex_count = sum(
                1
                for tok, is_start in en_pairs
                if not _is_tech_or_proper(tok, is_sentence_start=is_start)
                and count_syllables_en(tok) >= 3
            )
            complex_ratio = round(complex_count / total_en, 3)
            avg_len = round(sum(len(tok.replace("'", "")) for tok, _ in en_pairs) / total_en, 2)
            if en_fk_grade > MAX_FK_GRADE_EN:
                issues.append(f"FK grade {en_fk_grade:.2f} > {MAX_FK_GRADE_EN:.1f}")
            if complex_ratio > MAX_COMPLEX_WORD_RATIO_EN:
                issues.append(
                    f"complex word ratio {complex_ratio:.2f} > {MAX_COMPLEX_WORD_RATIO_EN:.2f}"
                )
            if avg_len > MAX_AVG_WORD_LEN_EN:
                issues.append(f"avg word length {avg_len:.2f} > {MAX_AVG_WORD_LEN_EN:.1f}")
        else:
            fk_grade = 0.0
            complex_ratio = 0.0
            avg_len = 0.0
    else:
        ar_words = _AR_WORD.findall(_strip_ar_diacritics(cleaned))
        fk_grade = None
        if ar_words:
            long_ar = sum(1 for w in ar_words if len(w) > MAX_AR_WORD_LETTERS)
            complex_ratio = round(long_ar / len(ar_words), 3)
            avg_len = round(sum(len(w) for w in ar_words) / len(ar_words), 2)
            if complex_ratio > MAX_LONG_WORD_RATIO_AR:
                issues.append(
                    f"long Arabic word ratio {complex_ratio:.2f} > {MAX_LONG_WORD_RATIO_AR:.2f}"
                )
        else:
            complex_ratio = 0.0
            avg_len = 0.0

    return ReadabilityResult(
        passed=not issues,
        language=language,
        word_count=word_count,
        sentence_count=sentence_count,
        avg_words_per_sentence=avg_wps,
        fk_grade=fk_grade,
        complex_word_ratio=complex_ratio,
        avg_word_len=avg_len,
        issues=tuple(issues),
    )


def extract_prompt_card_examples(prompt_body: str) -> list[str]:
    """Extract concrete card example lines (`SAY:`, `TIP:`, `WARNING:`) from a seed prompt body."""
    examples: list[str] = []
    for line in prompt_body.splitlines():
        match = _EXAMPLE_LINE.match(line)
        if not match:
            continue
        candidate = match.group(1).strip().strip("`").strip()
        if not candidate:
            continue
        if "<" in candidate or ">" in candidate or "{{" in candidate or "}}" in candidate:
            continue
        examples.append(candidate)
    return examples
