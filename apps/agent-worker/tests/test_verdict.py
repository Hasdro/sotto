import pytest

from sotto_worker.pipeline.verdict import DEFAULT_BANNED_OPENERS, VerdictParser


def feed_all(
    chunks: list[str], *, allowed_verdicts: list[str] | None = None
) -> tuple[str, str | None, str]:
    parser = VerdictParser(banned=DEFAULT_BANNED_OPENERS, allowed_verdicts=allowed_verdicts)
    shown = "".join(parser.feed(c) for c in chunks) + parser.finish()
    return parser.verdict, parser.kind, shown


@pytest.mark.parametrize(
    ("chunks", "verdict", "kind", "shown"),
    [
        (["SAY:", " Ten", " percent."], "answer", "say", "Ten percent."),
        (["TIP:", " Ask", " about timeline."], "answer", "tip", "Ask about timeline."),
        (
            ["WARNING:", " Never", " guarantee ROI."],
            "answer",
            "warning",
            "Never guarantee ROI.",
        ),
        (["ANSWER:", " Ten", " percent."], "answer", "answer", "Ten percent."),
        (["ANS", "WER: Yes", " it is."], "answer", "answer", "Yes it is."),
        (["  SAY:Yes"], "answer", "say", "Yes"),
        (["NO_SAFE", "_ANSWER"], "no_answer", None, ""),
        (["NO_SAFE_ANSWER", " because"], "no_answer", None, ""),
        (["SKIP"], "skip", None, ""),
        (["  skip", " — small talk"], "skip", None, ""),
        # Malformed / unprefixed / truncated text MUST drop to SKIP (no fallback-to-answer bug).
        (["Sure, ", "ten percent."], "skip", None, ""),
        (["Yes"], "skip", None, ""),
        (["Skipping ahead"], "skip", None, ""),
        (["AN"], "skip", None, ""),
        (["NO_SAFE"], "skip", None, ""),
        ([], "skip", None, ""),
        (["SAY: I hear you.\nWHY: Only insight."], "skip", None, ""),
    ],
)
def test_verdicts(chunks: list[str], verdict: str, kind: str | None, shown: str) -> None:
    assert feed_all(chunks) == (verdict, kind, shown)


def test_nothing_is_shown_while_the_verdict_is_pending() -> None:
    def _state(p: VerdictParser) -> str:
        return p.verdict

    parser = VerdictParser()
    assert parser.feed("NO_") == ""
    assert _state(parser) == "pending"
    p2 = VerdictParser()
    assert p2.feed("SKI") == ""
    assert _state(p2) == "pending"
    assert p2.feed("P") == ""
    assert p2.finish() == ""
    assert _state(p2) == "skip"


def test_allowed_verdicts_suppresses_disabled_verdicts() -> None:
    assert feed_all(["TIP: Pause."], allowed_verdicts=["skip", "say"]) == ("skip", None, "")
    assert feed_all(["WARNING: Stop."], allowed_verdicts=["skip", "say"]) == ("skip", None, "")
    assert feed_all(["SAY: Hi."], allowed_verdicts=["skip", "tip"]) == ("skip", None, "")
    assert feed_all(["NO_SAFE_ANSWER"], allowed_verdicts=["skip", "say"]) == ("skip", None, "")
    # Explicit skip disabled -> falls back to no_answer when no_safe_answer is active.
    assert feed_all(["SKIP"], allowed_verdicts=["say", "no_safe_answer"]) == (
        "no_answer",
        None,
        "",
    )
    assert feed_all(["SKIP — no"], allowed_verdicts=["say", "no_safe_answer"]) == (
        "no_answer",
        None,
        "",
    )
    assert feed_all(["SKIP"], allowed_verdicts=["say"]) == ("skip", None, "")


def test_verdict_parser_streaming_why_and_finish_edge_cases() -> None:
    from sotto_worker.pipeline.verdict import VerdictParser

    parser = VerdictParser(banned=("Great question!",))
    assert parser.presentation == "say"
    # Opener stripped across chunks, capitalization triggers on next chunk, WHY streams in finish().
    out = parser.feed("SAY: Great ")
    out += parser.feed("question! yes indeed.")
    out += parser.feed("\nWHY: builds rapport with too many")
    out += parser.feed(" extra explanatory words beyond the strict maximum twelve word cap today.")
    tail = parser.finish()
    combined = out + tail
    assert combined.startswith("Yes indeed.")
    assert "\nWHY:" in combined
    assert parser.cuts >= 1
    assert parser.strips == 1

    # NO_SAFE_ANSWER split cleanly without trailing space resolves in finish().
    p_no = VerdictParser()
    assert p_no.feed("NO_SAFE") == ""
    assert p_no.feed("_ANSWER") == ""
    assert p_no.finish() == ""
    assert p_no.verdict == "no_answer"

    # Disabled banned check and disabled WHY still resolve cleanly.
    p_noban = VerdictParser(banned=())
    assert p_noban.feed("TIP: Pause now.") == "Pause now."
    assert p_noban.presentation == "tip"

    # Underscore-prefixed lookalikes do not match SKIP / NO_SAFE_ANSWER boundaries.
    assert feed_all(["SKIP_OTHER"]) == ("skip", None, "")
    assert feed_all(["NO_SAFE_ANSWER_V2"]) == ("skip", None, "")

    # Trailing incomplete "\nWHY" without colon is stripped on final flush.
    assert feed_all(["SAY: Confirmed.\nWHY"]) == ("answer", "say", "Confirmed.")
