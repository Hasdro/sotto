"""Scripted calls (seed/demo/calls/*.json): demo playback and the synthetic replay. Text only;
real golden calls with audio live outside git (test-calls/README.md)."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from sotto_worker.contracts import Speaker

# "any": a plain statement may get a card (real models usually write one) or not (owner, 21 Oct:
# a card for every customer sentence when the model has something useful to say).
Expect = Literal["no_card", "playbook", "ai_or_holding", "any", "warning", "no_safe_answer"]
VALID_EXPECTS: frozenset[str] = frozenset(
    {"no_card", "playbook", "ai_or_holding", "any", "warning", "no_safe_answer"}
)


@dataclass(frozen=True)
class ScriptLine:
    speaker: Speaker
    text: str
    gap_ms: int
    duration_ms: int
    expect: Expect
    expect_replay: Expect | None = None
    expect_language: str | None = None
    expect_escalations: int | None = None
    expect_playbook_id: str | None = None
    simulate_policy_watch_failure: bool = False
    overlap_next_ms: int | None = None

    def replay_expect(self) -> Expect:
        """Effective expectation during replay runs (falls back to `expect`)."""
        return self.expect_replay if self.expect_replay is not None else self.expect


@dataclass(frozen=True)
class Scenario:
    id: str
    title: str
    language: str
    lines: tuple[ScriptLine, ...]
    card_language: str | None = None
    expected_language: str | None = None
    dna: str = ""
    dna_fields: dict[str, str] = field(default_factory=dict)
    context_brief: str = ""
    game_plan: str | None = None
    playbook: tuple[dict[str, Any], ...] = ()
    engine_config: dict[str, Any] = field(default_factory=dict)
    verify_call_state: bool = False
    verify_no_repeat: bool = False

    @classmethod
    def load(cls, path: Path) -> Scenario:
        raw = json.loads(path.read_text(encoding="utf-8"))
        scenario_id = str(raw["id"])
        parsed_lines: list[ScriptLine] = []
        for line in raw["lines"]:
            expect = line["expect"]
            if expect not in VALID_EXPECTS:
                raise ValueError(f"invalid expect {expect!r} in scenario {scenario_id!r}")
            expect_replay = line.get("expect_replay")
            if expect_replay is not None and expect_replay not in VALID_EXPECTS:
                raise ValueError(
                    f"invalid expect_replay {expect_replay!r} in scenario {scenario_id!r}"
                )
            parsed_lines.append(
                ScriptLine(
                    speaker=line["speaker"],
                    text=line["text"],
                    gap_ms=int(line["gap_ms"]),
                    duration_ms=int(line["duration_ms"]),
                    expect=expect,
                    expect_replay=expect_replay,
                    expect_language=line.get("expect_language"),
                    expect_escalations=(
                        int(line["expect_escalations"])
                        if line.get("expect_escalations") is not None
                        else None
                    ),
                    expect_playbook_id=line.get("expect_playbook_id"),
                    simulate_policy_watch_failure=bool(
                        line.get("simulate_policy_watch_failure", False)
                    ),
                    overlap_next_ms=(
                        int(line["overlap_next_ms"])
                        if line.get("overlap_next_ms") is not None
                        else None
                    ),
                )
            )
        return cls(
            id=scenario_id,
            title=raw["title"],
            language=raw["language"],
            lines=tuple(parsed_lines),
            card_language=raw.get("card_language"),
            expected_language=raw.get("expected_language"),
            dna=str(raw.get("dna") or ""),
            dna_fields={str(k): str(v) for k, v in (raw.get("dna_fields") or {}).items()},
            context_brief=str(raw.get("context_brief") or ""),
            game_plan=raw.get("game_plan"),
            playbook=tuple(raw.get("playbook") or ()),
            engine_config=dict(raw.get("engine_config") or {}),
            verify_call_state=bool(raw.get("verify_call_state", False)),
            verify_no_repeat=bool(raw.get("verify_no_repeat", False)),
        )


def load_all(directory: Path) -> list[Scenario]:
    return [Scenario.load(p) for p in sorted(directory.glob("*.json"))]
