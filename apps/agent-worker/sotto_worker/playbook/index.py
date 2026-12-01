from __future__ import annotations

import math
import re
from collections import Counter
from collections.abc import Collection
from dataclasses import dataclass
from pathlib import Path

HEADING = re.compile(r"^##\s+(?:Q|Objection):\s*(.+?)\s*$")
FIELD = re.compile(r"^-\s+([^:(]+?)\s*(?:\([^)]*\))?\s*:\s*(.*)$")
WORD = re.compile(r"[a-z0-9]+|[\u0600-\u06ff]+")
_AR_TASHKEEL = re.compile(r"[\u064b-\u065f\u0670\u0640]")
_AR_CHAR_NORM = str.maketrans(
    {"أ": "\u0627", "إ": "\u0627", "آ": "\u0627", "ى": "\u064a", "ة": "\u0647"}
)
STOPWORDS = frozenset(
    [
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "but",
        "by",
        "can",
        "could",
        "do",
        "does",
        "for",
        "from",
        "had",
        "has",
        "have",
        "how",
        "i",
        "im",
        "if",
        "in",
        "is",
        "it",
        "its",
        "just",
        "like",
        "me",
        "my",
        "of",
        "on",
        "or",
        "our",
        "so",
        "that",
        "the",
        "their",
        "them",
        "then",
        "there",
        "they",
        "this",
        "to",
        "us",
        "was",
        "we",
        "what",
        "whats",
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
        "honestly",
        "really",
        "actually",
        "please",
        "okay",
        "ok",
        "well",
    ]
)
AR_STOPWORDS = frozenset(
    {
        "من",
        "في",
        "علي",
        "عن",
        "مع",
        "الي",
        "او",
        "و",
        "ال",
        "هل",
        "كم",
        "كيف",
        "متي",
        "اين",
        "ماذا",
        "لماذا",
        "ما",
        "لا",
        "نعم",
        "اي",
        "ايوه",
        "طيب",
        "تمام",
        "هذا",
        "هذه",
        "ذلك",
        "تلك",
        "الذي",
        "التي",
        "الذين",
        "هو",
        "هي",
        "هم",
        "نحن",
        "انا",
        "انت",
        "انتم",
        "ان",
        "كان",
        "يكون",
        "بس",
        "يعني",
        "عشان",
        "عشن",
        "لو",
        "حتي",
        "اذا",
        "قد",
        "لم",
        "لن",
        "كل",
        "بعض",
        "عند",
        "بين",
        "عبر",
    }
)
KIND_BY_FILE = {"faq.md": "faq", "objections.md": "objection", "products.md": "product"}
# Contextual Bypass Gate threshold (Slice 5): high-confidence non-objection FAQ hits bypass LLM;
# lower matches and all objections pass top NEAR_ENTRIES into contextual suggest.
CONFIDENT = 0.72


@dataclass(frozen=True)
class PlaybookEntry:
    id: str
    kind: str
    question: str
    short_answer: str
    details: str = ""
    follow_up: str = ""
    tags: tuple[str, ...] = ()


@dataclass(frozen=True)
class PlaybookHit:
    entry: PlaybookEntry
    score: float


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower().replace("'", "")).strip("-")


def strip_ar_tashkeel(text: str) -> str:
    """Strip Arabic diacritics (tashkeel and tatweel) without altering base letters."""
    return _AR_TASHKEEL.sub("", text)


def normalize_ar_text(text: str) -> str:
    """Normalize Arabic diacritics and letter variants (alef, alef maksura, teh marbuta)."""
    return _AR_TASHKEEL.sub("", text).translate(_AR_CHAR_NORM)


def normalize_search_token(token: str) -> str:
    """Normalize a single token for search matching only (never alters displayed text)."""
    if not token:
        return ""
    if token.isascii():
        word = token.lower().replace("'", "")
        if not word or word in STOPWORDS:
            return ""
        if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
            word = word[:-1]
        return "" if word in STOPWORDS else word
    word = normalize_ar_text(token)
    if not word or word in AR_STOPWORDS:
        return ""
    if word.startswith("و") and len(word) - 1 >= 3:
        word = word[1:]
    if word.startswith("ال") and len(word) - 2 >= 3:
        word = word[2:]
    return "" if word in AR_STOPWORDS else word


def tokens(text: str) -> list[str]:
    out: list[str] = []
    for raw in WORD.findall(text.lower().replace("'", "")):
        norm = normalize_search_token(raw)
        if norm:
            out.append(norm)
    return out


_tokens = tokens


def parse_playbook(text: str, *, source: str) -> list[PlaybookEntry]:
    entries: list[PlaybookEntry] = []
    current: dict[str, str] | None = None

    def flush() -> None:
        if current and current.get("short answer"):
            tags = tuple(t.strip() for t in current.get("tags", "").split(",") if t.strip())
            entries.append(
                PlaybookEntry(
                    id=f"{source}#{_slug(current['question'])}",
                    kind=KIND_BY_FILE.get(source, "faq"),
                    question=current["question"],
                    short_answer=current["short answer"],
                    details=current.get("details", ""),
                    follow_up=current.get("follow-up question to ask", ""),
                    tags=tags,
                )
            )

    for line in text.splitlines():
        heading = HEADING.match(line)
        if heading:
            flush()
            current = {"question": heading.group(1)}
            continue
        field = FIELD.match(line)
        if field and current is not None:
            current[field.group(1).strip().lower()] = field.group(2).strip()
    flush()
    return entries


class PlaybookIndex:
    def __init__(self, entries: list[PlaybookEntry]) -> None:
        self.entries = entries
        docs = [
            tokens(e.question) * 3
            + tokens(" ".join(e.tags)) * 2
            + tokens(e.short_answer)
            + tokens(e.details)
            for e in entries
        ]
        df = Counter(token for doc in docs for token in set(doc))
        n = max(len(docs), 1)
        self._idf = {t: math.log((1 + n) / (1 + c)) + 1 for t, c in df.items()}
        self._vectors = [self._vector(doc) for doc in docs]

    @classmethod
    def from_directory(cls, directory: Path) -> PlaybookIndex:
        entries: list[PlaybookEntry] = []
        for path in sorted(directory.glob("*.md")):
            if path.name in {"README.md", "never-promise.md"}:
                continue
            entries += parse_playbook(path.read_text(encoding="utf-8"), source=path.name)
        return cls(entries)

    def _vector(self, tokens: list[str]) -> dict[str, float]:
        counts = Counter(tokens)
        vec = {t: c * self._idf.get(t, 0.0) for t, c in counts.items()}
        norm = math.sqrt(sum(v * v for v in vec.values())) or 1.0
        return {t: v / norm for t, v in vec.items()}

    def ranked(self, text: str, n: int) -> list[PlaybookHit]:
        """The `n` best-scoring entries, best first, whatever their confidence."""
        query = self._vector(_tokens(text))
        hits = [
            PlaybookHit(entry, sum(w * vec.get(t, 0.0) for t, w in query.items()))
            for entry, vec in zip(self.entries, self._vectors, strict=True)
        ]
        # Stable sort: on a tie the earlier entry wins, as the single-best scan did.
        return sorted(hits, key=lambda h: -h.score)[:n]

    def nearest(self, text: str) -> PlaybookHit | None:
        """Best match regardless of confidence (None only for an empty playbook)."""
        top = self.ranked(text, 1)
        return top[0] if top else None

    def lookup(self, text: str) -> PlaybookHit | None:
        best = self.nearest(text)
        return best if best is not None and best.score >= CONFIDENT else None


def can_bypass_to_playbook(
    hit: PlaybookHit | None,
    *,
    turn_kind: str,
    recent_topics: Collection[str] = (),
) -> bool:
    """Contextual Bypass Gate: zero-LLM bypass ONLY for fresh, non-objection FAQ >= CONFIDENT."""
    if hit is None or hit.score < CONFIDENT:
        return False
    if hit.entry.kind != "faq" or turn_kind == "objection":
        return False
    return hit.entry.id not in recent_topics


MATCH_MAX_CHARS = 600  # how much playbook text the model gets in `playbook.match` (T-032)
NEAR_ENTRIES = 3  # how many near entries the model sees when none is a confident match


def match_text(hits: list[PlaybookHit], max_chars: int = MATCH_MAX_CHARS) -> str:
    """The entries the model may draw on: question, short answer and details each, best first,
    capped at `max_chars` so the prompt (and its first token) stays small. Same as the engine's
    matchText (packages/engine/src/playbook.ts)."""
    out = ""
    for hit in hits:
        e = hit.entry
        piece = "\n".join(p.strip() for p in (e.question, e.short_answer, e.details) if p.strip())
        sep = "\n\n" if out else ""
        if len(out) + len(sep) + len(piece) <= max_chars:
            out += sep + piece
            continue
        room = max_chars - len(out) - len(sep)
        if room > 40:
            out += sep + _clip(piece, room)
        break
    return out


def _clip(text: str, max_chars: int) -> str:
    cut = text[: max_chars - 1]
    space = cut.rfind(" ")
    return f"{cut[:space] if space > max_chars / 2 else cut}…"
