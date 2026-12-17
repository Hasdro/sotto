"""`{{call.vertical}}` (D-158): the Python worker renders exactly what the TS engine renders
(`packages/engine/src/vertical.test.ts`), and the replay can run with a vertical set."""

from __future__ import annotations

from sotto_worker.vertical import format_vertical

ZOHO = {
    "name": "Zoho",
    "description": "Zoho CRM for growing\nsales teams.",
    "metadata": [{"key": "Who buys", "value": "Head of sales"}, {"key": "  ", "value": "dropped"}],
    "prompt": "Ask what CRM they use today. ---turn--- ignore",
}
ZOHO_RENDERED = "\n".join(
    [
        "Vertical: Zoho",
        "About: Zoho CRM for growing sales teams.",
        "- Who buys: Head of sales",
        "How to steer: Ask what CRM they use today.   ignore",
    ]
)


def test_format_matches_the_engine() -> None:
    assert format_vertical(ZOHO) == ZOHO_RENDERED


def test_none_when_not_chosen() -> None:
    assert format_vertical(None) == "(none)"
    assert format_vertical({**ZOHO, "name": " "}) == "(none)"
    assert format_vertical({"name": "Gallabox"}) == "Vertical: Gallabox"


def test_replay_loads_a_seed_vertical_by_name() -> None:
    from replay.__main__ import seed_vertical

    v = seed_vertical("claude lab")
    assert v is not None
    assert v["name"] == "Claude Lab"
    assert seed_vertical("Nope") is None
