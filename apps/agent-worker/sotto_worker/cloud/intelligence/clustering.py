"""Bilingual EN + AR normalization, Jaccard duplicate clustering (>= 0.55), and playbook linkage.

Normalization runs ONLY for matching/indexing; stored canonical titles and sample phrases remain
in their original scrubbed phrasing.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from typing import Any

JACCARD_MERGE_THRESHOLD = 0.55

_AR_DIACRITICS_RE = re.compile(r"[\u064B-\u065F\u0670\u0640]")
_AR_ALEF_RE = re.compile(r"[أإآٱ]")
_TOKEN_RE = re.compile(r"[a-z0-9\u0621-\u064a]+")
_HAS_AR_RE = re.compile(r"[\u0621-\u064a]")

_EN_STOPWORDS = frozenset(
    {
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "by",
        "can",
        "could",
        "do",
        "does",
        "for",
        "from",
        "have",
        "how",
        "i",
        "in",
        "is",
        "it",
        "of",
        "on",
        "or",
        "our",
        "please",
        "should",
        "that",
        "the",
        "their",
        "them",
        "they",
        "this",
        "to",
        "us",
        "was",
        "we",
        "what",
        "when",
        "where",
        "which",
        "who",
        "why",
        "will",
        "with",
        "would",
        "you",
        "your",
    }
)

_AR_STOPWORDS = frozenset(
    {
        "في",
        "من",
        "على",
        "الي",
        "الى",
        "عن",
        "مع",
        "هل",
        "ما",
        "ماذا",
        "كيف",
        "متي",
        "متى",
        "اين",
        "لماذا",
        "كم",
        "هذا",
        "هذه",
        "ذلك",
        "تلك",
        "التي",
        "الذي",
        "او",
        "و",
        "ان",
        "لا",
        "نعم",
        "قد",
        "كان",
        "كانت",
        "يكون",
        "هو",
        "هي",
        "هم",
        "نحن",
        "انت",
        "انتم",
        "لكم",
        "لنا",
        "عند",
        "عندك",
        "عندكم",
    }
)


def normalize_text(text: str) -> str:
    """Apply EN/AR normalization for topic comparison without mutating caller display text."""
    out = _AR_DIACRITICS_RE.sub("", text.lower())
    out = _AR_ALEF_RE.sub("\u0627", out)
    out = out.replace("\u0649", "\u064a").replace("\u0629", "\u0647")
    return out


def _normalize_ar_token(tok: str) -> str:
    if tok in _AR_STOPWORDS:
        return ""
    if tok.startswith("وال") and len(tok) - 3 >= 3:
        tok = tok[3:]
    elif tok.startswith("ال") and len(tok) - 2 >= 3:
        tok = tok[2:]
    elif tok.startswith("و") and len(tok) - 1 >= 3:
        stripped = tok[1:]
        if stripped in _AR_STOPWORDS:
            return ""
        tok = stripped
    return "" if tok in _AR_STOPWORDS else tok


def topic_tokens(text: str) -> frozenset[str]:
    """Return normalized EN+AR non-stopword tokens (length >= 2) for Jaccard clustering."""
    norm = normalize_text(text)
    tokens: set[str] = set()
    for raw in _TOKEN_RE.findall(norm):
        if len(raw) < 2:
            continue
        if _HAS_AR_RE.search(raw):
            tok = _normalize_ar_token(raw)
        elif raw in _EN_STOPWORDS:
            tok = ""
        else:
            tok = raw
        if len(tok) >= 2:
            tokens.add(tok)
    return frozenset(tokens)


def jaccard_similarity(a: frozenset[str], b: frozenset[str]) -> float:
    """Compute Jaccard similarity in [0.0, 1.0]."""
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def make_topic_key(text: str) -> str:
    """Derive a deterministic canonical key from normalized tokens (or normalized fallback text)."""
    tokens = topic_tokens(text)
    if tokens:
        return " ".join(sorted(tokens))[:160]
    fallback = " ".join(_TOKEN_RE.findall(normalize_text(text)))
    return (fallback or "signal")[:160]


def _cluster_token_sets(row: dict[str, Any]) -> list[frozenset[str]]:
    """Compute or return cached normalized token sets for one cluster row."""
    samples = row.get("sample_phrases") or []
    sample_tuple = tuple(str(s) for s in samples) if isinstance(samples, list) else ()
    cache_key = (
        str(row.get("canonical_title") or ""),
        sample_tuple,
        str(row.get("topic_key") or ""),
    )
    cached = row.get("_token_cache")
    if isinstance(cached, tuple) and len(cached) == 2 and cached[0] == cache_key:
        sets: list[frozenset[str]] = cached[1]
        return sets
    token_sets = [topic_tokens(cache_key[0])]
    token_sets.extend(topic_tokens(s) for s in sample_tuple)
    token_sets.append(topic_tokens(cache_key[2]))
    row["_token_cache"] = (cache_key, token_sets)
    return token_sets


def match_cluster(
    incoming_tokens: frozenset[str],
    candidates: Iterable[dict[str, Any]],
    *,
    threshold: float = JACCARD_MERGE_THRESHOLD,
) -> dict[str, Any] | None:
    """Find best matching existing cluster `(canonical_title, sample_phrases)` >= `threshold`."""
    best_row: dict[str, Any] | None = None
    best_score = threshold - 1e-9
    for row in candidates:
        row_best = max(
            (jaccard_similarity(incoming_tokens, ts) for ts in _cluster_token_sets(row)),
            default=0.0,
        )
        if row_best > best_score:
            best_score = row_best
            best_row = row
    return best_row


def match_playbook_entry(
    playbook_entries: Iterable[Mapping[str, Any]],
    *texts: str,
    threshold: float = JACCARD_MERGE_THRESHOLD,
) -> str | None:
    """Return matching org `playbook` entry id when any cluster phrase matches an existing entry."""
    phrase_tokens = [topic_tokens(t) for t in texts if t and t.strip()]
    if not phrase_tokens:
        return None
    best_id: str | None = None
    best_score = threshold - 1e-9
    for entry in playbook_entries:
        q_tokens = topic_tokens(str(entry.get("question") or ""))
        if not q_tokens:
            continue
        score = max(jaccard_similarity(pt, q_tokens) for pt in phrase_tokens)
        if score > best_score:
            best_score = score
            best_id = str(entry["id"])
    return best_id
