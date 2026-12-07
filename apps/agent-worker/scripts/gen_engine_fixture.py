"""Writes packages/engine/src/__tests__/bundle.json: a call bundle built from the seed (with no
keys) plus the worker's playbook answer for every demo customer line, so the TypeScript engine
is tested against the Python one (D-022). `--check` fails when the file is out of date."""

from __future__ import annotations

import asyncio
import json
import re
import sys
from typing import Any

from sotto_worker.adapters.llm.fake import FakeLLM
from sotto_worker.clock import FakeClock
from sotto_worker.cloud.bundle import Seed, build_bundle
from sotto_worker.company import CompanyProfile
from sotto_worker.contracts import LLMAdapter, TranscriptEvent
from sotto_worker.pipeline.session import CallSession, Escalation
from sotto_worker.playbook import PlaybookEntry, PlaybookIndex
from sotto_worker.prompts import PromptRegistry
from sotto_worker.protocol import CardMessage
from sotto_worker.router import ModelRouter, RoutingConfig, StageRoute
from sotto_worker.runtime import REPO_ROOT

TARGET = REPO_ROOT / "packages" / "engine" / "src" / "__tests__" / "bundle.json"
EXTRA = [
    "How much is the down payment?",
    "Is there parking?",
    "Do you allow pets?",
    "What's the service charge per square foot?",
    "Can I see it this weekend?",
    "متى التسليم؟",
]

LONG = "We looked at several towers across the marina and the creek this month. " * 5

# Cross-engine parity cases (RED-01, D-148): the same transcript events and scripted model reply go
# through this worker and through the TypeScript engine; both must send the model the same
# customer turn (short-statement lead-in stitching, LEAD_IN_GAP_MS = 4000) and show the same
# cards for each SAY: / SKIP verdict. `expect_turns` is the hand-written rule, `turns`/`cards`
# are what the worker produced. Events: [speaker, text, start_ms, end_ms].
PARITY_CASES: list[dict[str, Any]] = [
    {
        "name": "short statement within 4000 ms is stitched",
        "reply": "SAY: Ask what caught their eye.",
        "events": [
            ["customer", "We saw your ad.", 0, 2000],
            ["customer", "It was on Instagram last week.", 3000, 5000],
        ],
        "expect_turns": [
            "We saw your ad.",
            "We saw your ad. It was on Instagram last week.",
        ],
    },
    {
        "name": "gap of exactly 4000 ms still stitches",
        "reply": "SAY: Ask what caught their eye.",
        "events": [
            ["customer", "We saw your ad.", 0, 2000],
            ["customer", "It was on Instagram last week.", 6000, 8000],
        ],
        "expect_turns": [
            "We saw your ad.",
            "We saw your ad. It was on Instagram last week.",
        ],
    },
    {
        "name": "gap after 4000 ms is not stitched",
        "reply": "SAY: Ask what caught their eye.",
        "events": [
            ["customer", "We saw your ad.", 0, 2000],
            ["customer", "It was on Instagram last week.", 6001, 8000],
        ],
        "expect_turns": ["We saw your ad.", "It was on Instagram last week."],
    },
    {
        "name": "a question before is not stitched",
        "reply": "SAY: Ask what caught their eye.",
        "events": [
            ["customer", "Is there parking?", 0, 1500],
            ["customer", "It was on Instagram last week.", 2000, 4000],
        ],
        "expect_turns": ["Is there parking?", "It was on Instagram last week."],
    },
    {
        "name": "a long statement before is not stitched",
        "reply": "SAY: Ask what caught their eye.",
        "events": [
            ["customer", LONG.strip(), 0, 2000],
            ["customer", "It was on Instagram last week.", 3000, 5000],
        ],
        "expect_turns": [LONG.strip(), "It was on Instagram last week."],
    },
    {
        "name": "agent speech neither stitches nor triggers a card",
        "reply": "SAY: Ask what caught their eye.",
        "events": [
            ["customer", "We saw your ad.", 0, 2000],
            ["agent", "Thanks for calling, how can I help today?", 2200, 3500],
            ["customer", "It was on Instagram last week.", 4000, 6000],
        ],
        "expect_turns": [
            "We saw your ad.",
            "It was on Instagram last week.",
        ],
    },
    {
        "name": "SKIP shows no card",
        "reply": "SKIP",
        "events": [["customer", "We saw your ad.", 0, 2000]],
        "expect_turns": ["We saw your ad."],
    },
    {
        "name": "SAY verdict shows the words after the label",
        "reply": "SAY: Great, shall I send the agreement now?",
        "events": [["customer", "Sounds good, how do I sign up?", 0, 2000]],
        "expect_turns": ["Sounds good, how do I sign up?"],
    },
    {
        "name": "TIP verdict shows a tip card",
        "reply": "TIP: Slow down and let them finish.",
        "events": [["customer", "We saw your ad.", 0, 2000]],
        "expect_turns": ["We saw your ad."],
    },
    {
        "name": "text without a verdict shows no card",
        "reply": "Sure, here are the details without a verdict.",
        "events": [["customer", "Do you allow pets?", 0, 2000]],
        "expect_turns": ["Do you allow pets?"],
    },
]


def _turn_of(prompt_text: str) -> str:
    m = re.search(r"<customer_turn>\n(.*?)\n</customer_turn>", prompt_text, re.DOTALL)
    return m.group(1).strip() if m else ""


async def _run_parity_case(case: dict[str, Any]) -> dict[str, Any]:
    clock = FakeClock()
    llm = FakeLLM(clock=clock, model="m1", text=case["reply"], first_token_ms=0, chunk_ms=0)
    fakes: dict[str, LLMAdapter] = {"m1": llm}
    router = ModelRouter(
        RoutingConfig(stages={"suggest": StageRoute(provider="fake", model="m1")}),
        lambda route: fakes[route.model],
        clock,
    )
    cards: list[CardMessage] = []

    async def on_card(card: CardMessage) -> None:
        cards.append(card)

    async def on_escalation(_: Escalation) -> None:
        return None

    company = CompanyProfile.load(REPO_ROOT / "seed" / "demo" / "company.yaml").with_overrides(
        ai_answers_allowed=True, agent_context=True
    )
    session = CallSession(
        call_id="0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c",
        company=company,
        router=router,
        prompts=PromptRegistry.from_seed(REPO_ROOT / "seed" / "prompts"),
        playbook=PlaybookIndex([]),
        clock=clock,
        on_card=on_card,
        on_escalation=on_escalation,
        on_timing=lambda _: None,
        call_state_enabled=False,
    )
    for speaker, text, start_ms, end_ms in case["events"]:
        event = TranscriptEvent(
            speaker=speaker, text=text, final=True, start_ms=start_ms, end_ms=end_ms
        )
        await session.on_transcript(event, t0_ms=end_ms)
        await session.drain()
    await session.close()
    turns = [_turn_of("\n".join(m.content for m in req.messages)) for req in llm.requests]
    order: list[str] = []
    by_id: dict[str, list[str]] = {}
    meta: dict[str, tuple[str, str]] = {}
    for c in cards:
        if c.card_id not in by_id:
            order.append(c.card_id)
            by_id[c.card_id] = []
            meta[c.card_id] = (c.type, c.source)
        by_id[c.card_id].append(c.delta)
    shown = [[*meta[i], "".join(by_id[i])] for i in order]
    return {**case, "turns": turns, "cards": shown}


def parity_cases() -> list[dict[str, Any]]:
    out = [asyncio.run(_run_parity_case(case)) for case in PARITY_CASES]
    for c in out:
        if c["turns"] != c["expect_turns"]:
            raise SystemExit(f"parity case {c['name']!r}: worker sent {c['turns']!r}")
    return out


def build() -> str:
    seed = Seed.load()
    bundle = build_bundle(
        seed,
        company_name="Palm Grove Realty (demo)",
        settings={},
        routes={},
        own_playbook=[],
        keys=None,
        samples=True,
    )
    index = PlaybookIndex(
        [
            PlaybookEntry(
                id=e["id"],
                kind=e["kind"],
                question=e["question"],
                short_answer=e["short_answer"],
                details=e["details"],
                follow_up=e["follow_up"],
                tags=tuple(e["tags"]),
            )
            for e in bundle["playbook"]
        ]
    )
    lines = [ln["text"] for s in bundle["scenarios"] for ln in s["lines"]] + EXTRA
    lookups = {}
    for text in lines:
        hit = index.lookup(text)
        lookups[text] = hit.entry.id if hit else None
    return (
        json.dumps(
            {"bundle": bundle, "lookups": lookups, "parity": parity_cases()},
            ensure_ascii=False,
            indent=1,
        )
        + "\n"
    )


def main(argv: list[str]) -> int:
    text = build()
    if "--check" in argv:
        if not TARGET.exists() or TARGET.read_text(encoding="utf-8") != text:
            print(f"{TARGET} is out of date: run `pnpm gen`", file=sys.stderr)
            return 1
        return 0
    TARGET.write_text(text, encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
