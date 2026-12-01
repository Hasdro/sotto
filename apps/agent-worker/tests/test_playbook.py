import pytest

from sotto_worker.playbook import PlaybookIndex, parse_playbook
from tests.conftest import REPO_ROOT

DEMO = REPO_ROOT / "seed" / "demo" / "playbook"


@pytest.fixture(scope="module")
def index() -> PlaybookIndex:
    return PlaybookIndex.from_directory(DEMO)


def test_parses_the_readme_entry_format() -> None:
    entries = parse_playbook(
        "## Q: Do you include furniture?\n"
        "- Short answer (≤ 25 words, what the agent can say): Yes, fully furnished.\n"
        "- Details (for the agent's eyes): Kitchen and wardrobes.\n"
        "- Follow-up question to ask: Which room matters most?\n"
        "- Tags: furniture, package\n",
        source="faq.md",
    )
    assert len(entries) == 1
    e = entries[0]
    assert (e.id, e.question, e.short_answer) == (
        "faq.md#do-you-include-furniture",
        "Do you include furniture?",
        "Yes, fully furnished.",
    )
    assert e.follow_up == "Which room matters most?"
    assert e.tags == ("furniture", "package")
    assert e.kind == "faq"


def test_every_demo_short_answer_fits_on_a_card(index: PlaybookIndex) -> None:
    assert len(index.entries) >= 16
    for entry in index.entries:
        assert len(entry.short_answer.split()) <= 25, entry.id


@pytest.mark.parametrize(
    ("utterance", "expected"),
    [
        ("How much is a two bedroom?", "faq.md#how-much-is-a-two-bedroom-apartment"),
        ("What's the payment plan like?", "faq.md#what-is-the-payment-plan"),
        ("when will it be ready for handover", "faq.md#when-is-handover"),
        ("Another company quoted us 20% less.", "objections.md#another-company-quoted-us-less"),
        ("Honestly it's too expensive for us.", "objections.md#its-too-expensive"),
        (
            "Just send me the details on WhatsApp",
            "objections.md#just-send-me-the-details-on-whatsapp",
        ),
    ],
)
def test_finds_the_right_top_entry(index: PlaybookIndex, utterance: str, expected: str) -> None:
    hit = index.nearest(utterance)
    assert hit is not None, utterance
    assert hit.entry.id == expected
    assert hit.score > 0.4


def test_confident_threshold_is_072_and_lookup_respects_it(index: PlaybookIndex) -> None:
    from sotto_worker.playbook.index import CONFIDENT

    assert pytest.approx(0.72) == CONFIDENT
    assert index.lookup("How much is a two-bedroom apartment?") is not None
    # Paraphrased / non-exact FAQ below 0.72 goes to contextual suggest instead of static dump.
    assert index.lookup("when will it be ready for handover") is None


@pytest.mark.parametrize(
    "utterance", ["Do you allow pets in the building?", "Is there a school nearby?"]
)
def test_returns_nothing_without_a_confident_match(index: PlaybookIndex, utterance: str) -> None:
    assert index.lookup(utterance) is None


def test_ranks_the_nearest_entries_best_first(index: PlaybookIndex) -> None:
    top = index.ranked("Is there covered parking for two cars?", 3)
    assert len(top) == 3
    assert [h.score for h in top] == sorted((h.score for h in top), reverse=True)
    best = index.nearest("Is there covered parking for two cars?")
    assert best is not None
    assert top[0].entry.id == best.entry.id
    assert top[0].entry.id == "faq.md#is-there-parking"


def test_match_text_gives_the_model_the_near_entries_within_600_characters(
    index: PlaybookIndex,
) -> None:
    """Same as the engine's matchText (T-032): best first, capped so the prompt stays small."""
    from sotto_worker.playbook.index import match_text

    top = index.ranked("How do the payments work for the flat?", 3)
    text = match_text(top)
    assert len(text) <= 600
    assert text.startswith(top[0].entry.question)


def test_arabic_normalization_indexes_details_and_keeps_original_text() -> None:
    from sotto_worker.playbook import PlaybookEntry
    from sotto_worker.playbook.index import (
        can_bypass_to_playbook,
        normalize_search_token,
        tokens,
    )

    assert normalize_search_token("السِّعْرُ") == "سعر"
    assert normalize_search_token("والخِدْمَة") == "خدمه"
    assert normalize_search_token("إدارة") == "اداره"
    assert normalize_search_token("أو") == ""
    assert normalize_search_token("ال") == ""
    assert normalize_search_token("CRM") == "crm"
    assert normalize_search_token("API") == "api"

    ar_faq = PlaybookEntry(
        id="ar#1",
        kind="faq",
        question="هل يدعم النظام الربط عبر API؟",
        short_answer="نعم، يوجد تكامل جاهز مع CRM عبر API.",
        details="الربط السحابي يتم خلال يوم واحد.",
        tags=("تكامل", "ربط"),
    )
    ar_obj = PlaybookEntry(
        id="ar#obj",
        kind="objection",
        question="السعر غالي مقارنة بالمنافسين",
        short_answer="نراجع العائد الشهري معك.",
        tags=("سعر",),
    )
    pb = PlaybookIndex([ar_faq, ar_obj])
    # Searches across question + tags*2 + short_answer + details (AR norm + EN tech tokens).
    hit_details = pb.nearest("التكامل السحابى مع API")
    assert hit_details is not None
    assert hit_details.entry.id == "ar#1"
    # Original display text is never mutated by search normalization.
    assert hit_details.entry.question == "هل يدعم النظام الربط عبر API؟"
    assert hit_details.entry.short_answer == "نعم، يوجد تكامل جاهز مع CRM عبر API."

    # Contextual Bypass Gate: >=0.72, kind=='faq', turn_kind!='objection', not in recent_cards.
    exact_faq = PlaybookEntry(
        id="f1", kind="faq", question="What is SLA?", short_answer="SLA is 99.9%.", tags=("sla",)
    )
    weak_faq = PlaybookEntry(
        id="f2",
        kind="faq",
        question="What is your onboarding timeline?",
        short_answer="Takes two weeks across kickoff, integration, training, and validation.",
    )
    pb2 = PlaybookIndex([exact_faq, weak_faq, ar_obj])
    faq_hit = pb2.nearest("What is SLA?")
    assert faq_hit is not None
    assert faq_hit.score >= 0.72
    assert can_bypass_to_playbook(faq_hit, turn_kind="question", recent_topics=()) is True
    assert can_bypass_to_playbook(faq_hit, turn_kind="objection", recent_topics=()) is False
    assert can_bypass_to_playbook(faq_hit, turn_kind="question", recent_topics={"f1"}) is False
    weak_hit = pb2.nearest("onboarding?")
    assert weak_hit is not None
    assert weak_hit.score < 0.72
    assert can_bypass_to_playbook(weak_hit, turn_kind="question", recent_topics=()) is False
    assert (
        can_bypass_to_playbook(
            pb2.nearest("السعر غالي مقارنة بالمنافسين"), turn_kind="question", recent_topics=()
        )
        is False
    )
    assert "api" in tokens("API والربط")
