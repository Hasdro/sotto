"""One call's live path (P2.5) with the R2 chain (P2.6) and per-card telemetry (P2.7).

customer final turn → trigger → playbook → (AI via router, backup race) → streamed card,
with the holding line at t0+1400 ms, a late answer replacing it until t0+5 s, and exactly one
escalation per (call, question). ARCHITECTURE §4 and §5.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import re
import uuid
from collections import deque
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from sotto_worker.clock import Clock
from sotto_worker.cloud.cards.store import HOW_WE_TALK_MAX, TONE_PRESETS
from sotto_worker.cloud.coach.api import get_game_plan
from sotto_worker.cloud.memory import api as memory_api
from sotto_worker.company import CompanyProfile
from sotto_worker.contracts import LLMRequest, Message, TranscriptEvent
from sotto_worker.pipeline.call_state import CallStateUpdater
from sotto_worker.pipeline.policy_watch import AgentPolicyWatcher
from sotto_worker.pipeline.trigger import (
    TurnKind,
    classify,
    is_half_finished_sentence,
    is_pure_filler,
    needs_answer,
)
from sotto_worker.pipeline.verdict import (
    DEFAULT_BANNED_OPENERS,
    Presentation,
    VerdictParser,
    presentation_for_kind,
    split_why,
)
from sotto_worker.playbook import PlaybookIndex
from sotto_worker.playbook.index import (
    NEAR_ENTRIES,
    PlaybookHit,
    can_bypass_to_playbook,
    match_text,
)
from sotto_worker.prompts import TURN_MARKER, PromptContext, PromptRegistry, split_turn
from sotto_worker.protocol import CardMessage, CardTiming
from sotto_worker.room import EchoGate
from sotto_worker.router import ModelRouter, RouteResult
from sotto_worker.telemetry import CardTimingRecord
from sotto_worker.vertical import format_vertical

HOLDING_AT_MS = 1400  # sent so it renders before the 1500 ms R1 limit
LATE_ANSWER_UNTIL_MS = 5000  # an answer by then replaces the holding line; otherwise escalate
ANSWER_HARD_LIMIT_MS = 8000  # a streaming answer is closed by then, whatever the provider does
CONTEXT_WINDOW_MS = 60_000
RECENT_CARDS_WINDOW = 3
# A short customer statement this close before a customer sentence is sent to the AI prompt and
# manager escalations, while playbook matching stays on the current sentence alone (RED-01, D-148).
LEAD_IN_GAP_MS = 4000
LEAD_IN_MAX_CHARS = 300
SUGGEST_VERDICT_KEYS = ("skip", "say", "tip", "warning", "no_safe_answer")
LANGUAGE_NAME = {"en": "English", "ar": "Arabic"}
_URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)
_TECH_LOANWORDS = frozenset(
    {
        "crm",
        "api",
        "erp",
        "cloud",
        "saas",
        "sla",
        "ai",
        "ui",
        "ux",
        "sdk",
        "sso",
        "vpn",
        "http",
        "https",
        "url",
        "pdf",
        "json",
        "sql",
        "sip",
        "voip",
        "sms",
        "otp",
        "roi",
        "kpi",
        "b2b",
        "b2c",
        "zoho",
        "zoom",
        "whatsapp",
        "excel",
    }
)

CardType = Literal["answer", "question", "objection", "signal", "warning", "holding"]

# Which card each kind of customer turn gets (owner, 21 Oct); mirrors packages/engine.
CARD_FOR: dict[TurnKind, CardType] = {
    "question": "answer",
    "objection": "objection",
    "signal": "signal",
    "statement": "question",
}

_TURN_PRIORITY: dict[TurnKind, int] = {
    "objection": 4,
    "signal": 3,
    "question": 2,
    "statement": 1,
}

CardSource = Literal["playbook", "ai", "backup", "holding"]


@dataclass(frozen=True)
class Escalation:
    """R2 step 4. `question_hash` is the idempotency key with `call_id` (ARCHITECTURE §5)."""

    call_id: str
    company_id: str
    question: str
    question_hash: str
    language: str
    transcript_excerpt: str
    at_ms: int


def question_hash(text: str) -> str:
    normalised = re.sub(r"[\W_]+", " ", text.lower()).strip()
    return hashlib.sha256(normalised.encode()).hexdigest()[:16]


@dataclass(frozen=True)
class _RecentCard:
    presentation: str
    text: str
    topic_id: str | None = None


class _CardWriter:
    def __init__(
        self,
        session: CallSession,
        *,
        card_type: CardType,
        source: CardSource,
        label: str | None,
        turn: _Turn,
        result: RouteResult | None = None,
        presentation: Presentation | None = None,
        topic_id: str | None = None,
    ) -> None:
        self._s = session
        self.card_id = session.new_id()
        self._type = card_type
        self._source = source
        self._label = label
        self._turn = turn
        self._result = result
        self._presentation: Presentation = (
            presentation
            if presentation is not None
            else (
                "holding"
                if card_type == "holding"
                else ("warning" if card_type == "warning" else "say")
            )
        )
        self._topic_id = topic_id
        self._seq = 0
        self._first_delta_ms: int | None = None
        self._chunks: list[str] = []
        self.closed = False

    async def delta(self, text: str, *, done: bool = False) -> None:
        now = self._s.clock.now_ms()
        is_first = self._seq == 0
        timing = None
        if is_first:
            self._first_delta_ms = max(now - self._turn.t0_ms, 0)
            timing = CardTiming(
                turn_end_ms=0,
                stt_final_ms=self._turn.stt_final_ms,
                lookup_ms=self._turn.lookup_ms,
                first_token_ms=self._first_token_ms(now),
            )
        if text:
            self._chunks.append(text)
        card = CardMessage(
            v=1,
            card_id=self.card_id,
            call_id=self._s.call_id,
            turn_id=self._turn.turn_id,
            seq=self._seq,
            type=self._type,
            source=self._source,
            presentation=self._presentation if is_first else None,
            label=self._label if is_first else None,
            delta=text,
            done=done,
            timing=timing,
        )
        self._seq += 1
        self.closed = done
        await self._s.on_card(card)
        if done:
            full_text = "".join(self._chunks).strip()
            main_text, _ = split_why(full_text)
            single_line = " ".join(main_text.split())
            if self._type != "holding" and single_line:
                self._s._record_recent_card(
                    self._presentation, single_line, topic_id=self._topic_id
                )
            self._record(now)
        if is_first:
            await self._s._on_card_emitted(self.card_id, self._turn.turn_id)

    def _first_token_ms(self, now: int) -> int:
        if self._result is not None and self._result.first_token_at_ms is not None:
            return max(self._result.first_token_at_ms - self._turn.t0_ms, 0)
        return max(now - self._turn.t0_ms, 0)

    def _record(self, now: int) -> None:
        result = self._result or RouteResult()
        self._s.on_timing(
            CardTimingRecord(
                call_id=self._s.call_id,
                card_id=self.card_id,
                company_id=self._s.company.company_id,
                turn_kind=self._turn.kind,
                source=self._source,
                t0_ms=self._turn.t0_ms,
                stt_final_ms=self._turn.stt_final_ms,
                lookup_ms=self._turn.lookup_ms,
                first_token_ms=(
                    max(result.first_token_at_ms - self._turn.t0_ms, 0)
                    if result.first_token_at_ms is not None
                    else None
                ),
                first_delta_ms=self._first_delta_ms if self._first_delta_ms is not None else 0,
                total_ms=max(now - self._turn.t0_ms, 0),
                provider=result.provider,
                model=result.model,
                fallback_reason=result.fallback_reason,
                prompt_tokens=result.prompt_tokens,
                completion_tokens=result.completion_tokens,
                cached_tokens=result.cached_tokens,
                cache_read_input_tokens=result.cache_read_input_tokens,
                cache_creation_input_tokens=result.cache_creation_input_tokens,
                hold_wait_ms=self._turn.hold_wait_ms,
            )
        )


@dataclass
class _PendingTurnHandle:
    turn_id: str
    # The turn itself, so a release can still escalate its question (R2 step 4, D-165).
    turn: _Turn | None = None
    task: asyncio.Task[None] | None = None
    writer: _CardWriter | None = None
    holding_sent: bool = False
    aborted: bool = False


@dataclass(frozen=True)
class _QueuedTurn:
    event: TranscriptEvent
    text: str
    kind: TurnKind | None
    t0_ms: int


@dataclass
class _Turn:
    turn_id: str
    event: TranscriptEvent
    prompt_text: str
    kind: TurnKind
    t0_ms: int
    stt_final_ms: int
    language: str
    lookup_ms: int = 0
    lookup_text: str | None = None
    hold_wait_ms: int = 0
    # The nearest playbook entries (score > 0), best first; the model sees them (T-032).
    nearest: list[PlaybookHit] = field(default_factory=list)


class CallSession:
    def __init__(
        self,
        *,
        call_id: str,
        company: CompanyProfile,
        router: ModelRouter,
        prompts: PromptRegistry,
        playbook: PlaybookIndex,
        clock: Clock,
        on_card: Callable[[CardMessage], Awaitable[None]],
        on_escalation: Callable[[Escalation], Awaitable[None]],
        on_timing: Callable[[CardTimingRecord], None],
        new_id: Callable[[], str] = lambda: str(uuid.uuid4()),
        holding_at_ms: int | None = None,
        late_answer_until_ms: int | None = None,
        local_badge: str | None = None,
        learned: Sequence[str] = (),
        user_id: str | None = None,
        agent_tone: str = "casual",
        how_we_talk: str = "",
        banned_phrases: tuple[str, ...] | list[str] = DEFAULT_BANNED_OPENERS,
        style_memory: Sequence[str] | None = None,
        game_plan: str | None = None,
        context_brief: str = "",
        vertical: Mapping[str, Any] | None = None,
        call_state_enabled: bool = True,
        on_call_state: Callable[[str], Awaitable[None]] | None = None,
        card_hold_enabled: bool = False,
        on_hold_state: Callable[[str, bool, bool], Awaitable[None]] | None = None,
    ) -> None:
        if agent_tone not in TONE_PRESETS:
            raise ValueError(f"invalid tone preset: {agent_tone!r}")
        self.call_id = call_id
        self.company = company
        self.clock = clock
        self.on_card = on_card
        self.on_timing = on_timing
        self._router = router
        self._prompts = prompts
        self._playbook = playbook
        self._on_escalation = on_escalation
        self.new_id = new_id
        self._routing = company.routing()
        self._events: list[TranscriptEvent] = []
        self._tasks: set[asyncio.Task[None]] = set()
        self._active_pending: _PendingTurnHandle | None = None
        self._sticky_language: str | None = None
        self._ar_lang_score = 0.0
        self._en_lang_score = 0.0
        self._escalated: set[str] = set()
        self._recent_cards: deque[_RecentCard] = deque(maxlen=RECENT_CARDS_WINDOW)
        timing_cfg = dict(company.engine_config.get("timing") or {})
        self.holding_at_ms = (
            int(timing_cfg.get("holding_at_ms", HOLDING_AT_MS))
            if holding_at_ms is None
            else holding_at_ms
        )
        self.late_answer_until_ms = (
            int(timing_cfg.get("late_answer_until_ms", LATE_ANSWER_UNTIL_MS))
            if late_answer_until_ms is None
            else late_answer_until_ms
        )
        self.answer_hard_limit_ms = max(ANSWER_HARD_LIMIT_MS, self.late_answer_until_ms + 3000)
        self._local_badge = local_badge
        self._learned = tuple(learned)
        self.echo_gate = EchoGate()
        self.prompts_key = "suggest"
        self.user_id = user_id or ""
        self.agent_tone = agent_tone
        self._how_we_talk = " ".join(how_we_talk.split()).strip()[:HOW_WE_TALK_MAX]
        self._banned_phrases = tuple(banned_phrases)
        self._style_memory = list(style_memory) if style_memory is not None else None
        self._game_plan = game_plan
        self._context_brief = context_brief
        # D-158: the selling vertical; assign `session.vertical` to switch from the next turn.
        self.vertical = vertical
        self._base_call_state_enabled = call_state_enabled
        self.verdict_cuts = 0
        self.verdict_strips = 0
        # D-165: hold/release state (opt-in via card_hold_enabled so legacy callers stay intact).
        self._card_hold_enabled = card_hold_enabled
        self._card_release = (
            company.card_release if company.card_release in ("got_it", "timeout") else "got_it"
        )
        self._card_release_seconds = max(10, min(120, int(company.card_release_seconds)))
        self._on_hold_state = on_hold_state
        self._pending_fragment = ""
        self._held_card_id: str | None = None
        self._held_turn_id: str | None = None
        self._held_customer_said_more = False
        self._hold_timeout_task: asyncio.Task[None] | None = None
        self._queued_turns: list[_QueuedTurn] = []
        self._holding_line_index = 0
        self._call_state = CallStateUpdater(
            call_id=call_id,
            company_id=company.company_id,
            router=router,
            routing=self._routing,
            prompts=prompts,
            clock=clock,
            on_update=on_call_state,
        )
        self._policy_watch = AgentPolicyWatcher(
            call_id=call_id,
            company=company,
            router=router,
            routing=self._routing,
            prompts=prompts,
            clock=clock,
        )

    def _context_source_enabled(self, key: str) -> bool:
        sources = self.company.engine_config.get("context_sources") or {}
        return bool(sources.get(key, True))

    @property
    def _call_state_enabled(self) -> bool:
        return self._base_call_state_enabled and self._context_source_enabled("call_state")

    def _load_style_memory_once(self) -> list[str]:
        if self._style_memory is not None:
            return self._style_memory
        if self.user_id and memory_api._default_store is not None:
            try:
                loaded = memory_api.get_style_memory(self.company.company_id, self.user_id)
            except Exception:
                loaded = []
            self._style_memory = loaded or list(self._learned)
        else:
            self._style_memory = list(self._learned)
        return self._style_memory

    def _load_game_plan_once(self) -> str:
        if self._game_plan is None:
            self._game_plan = get_game_plan(self.company.company_id, self.call_id) or ""
        return self._game_plan

    async def warm(self) -> None:
        """Call start: open model connections and pre-load style memory / game plan off-loop."""
        if self._style_memory is None:
            await asyncio.to_thread(self._load_style_memory_once)
        if self._context_source_enabled("game_plan") and self._game_plan is None:
            await asyncio.to_thread(self._load_game_plan_once)
        await self._router.warm("suggest", self._routing)

    def on_agent_voice(self, *, start_ms: int, end_ms: int, text: str = "") -> None:
        """Agent voice activity (VAD; text only when agent context is on), for echo gating."""
        self.echo_gate.agent_voice(start_ms, end_ms, text)

    def language_for(self, customer_text: str) -> str:
        """Sticky per-session language confidence for `auto` mode (immune to single loanwords)."""
        if self.company.card_language in ("en", "ar"):
            return self.company.card_language
        cleaned = _URL_RE.sub(" ", customer_text)
        ar_tokens = re.findall(r"[\u0600-\u06ff]+", cleaned)
        en_tokens = re.findall(r"[A-Za-z]+", cleaned)
        treat_caps_as_acronym = bool(ar_tokens) or self._sticky_language == "ar"
        strong_en = [
            w
            for w in en_tokens
            if w.lower() not in _TECH_LOANWORDS
            and not (treat_caps_as_acronym and w.isupper() and 2 <= len(w) <= 6)
        ]
        ar_count = len(ar_tokens)
        en_count = len(strong_en)
        self._ar_lang_score = self._ar_lang_score * 0.6 + ar_count
        self._en_lang_score = self._en_lang_score * 0.6 + en_count
        if self._sticky_language is None:
            if ar_count > 0 and ar_count >= en_count:
                self._sticky_language = "ar"
                return "ar"
            if en_count > 0:
                self._sticky_language = "en"
                return "en"
            return "ar" if any("؀" <= ch <= "ۿ" for ch in customer_text) else "en"
        if (
            self._sticky_language == "ar"
            and ar_count == 0
            and en_count >= 2
            and self._en_lang_score > self._ar_lang_score
        ):
            self._sticky_language = "en"
        elif (
            self._sticky_language == "en"
            and en_count == 0
            and ar_count >= 2
            and self._ar_lang_score > self._en_lang_score
        ):
            self._sticky_language = "ar"
        return self._sticky_language

    async def on_transcript(self, event: TranscriptEvent, *, t0_ms: int) -> str | None:
        """Feed a transcript event. `t0_ms` is when the speaker stopped (the R1 clock start).
        Returns the turn_id when the event starts a turn that will produce a card."""
        if not event.final:
            return None  # drafting on partials: P2.5 follow-up (ARCHITECTURE §4)
        if event.speaker == "customer" and self.echo_gate.is_echo(
            start_ms=event.start_ms, end_ms=event.end_ms, text=event.text
        ):
            return None  # the agent's own voice coming back on the SIP leg (R4, F-18)
        if event.speaker == "agent" and not self.company.agent_context:
            return None
        previous = self._events[-1] if self._events else None
        self._events.append(event)
        if len(self._events) > 500:
            del self._events[:-500]
        if event.speaker == "agent":
            if self._policy_watch.is_enabled():
                lang = (
                    self.company.card_language
                    if self.company.card_language in ("en", "ar")
                    else ("ar" if any("؀" <= ch <= "ۿ" for ch in event.text) else "en")
                )
                stt_final_ms = max(self.clock.now_ms() - t0_ms, 0)
                watch_task = asyncio.create_task(
                    self._policy_watch.check_turn(
                        event.text,
                        transcript_last_60s=self._context(event.end_ms),
                        t0_ms=t0_ms,
                        stt_final_ms=stt_final_ms,
                        language=lang,
                        on_card=self.on_card,
                        on_timing=self.on_timing,
                        new_id=self.new_id,
                    )
                )
                self._tasks.add(watch_task)
                watch_task.add_done_callback(self._tasks.discard)
            return None  # R4: agent speech never classifies, queues, or triggers normal cards

        # D-165: while a customer-speech card is held, queue incoming customer turns for context.
        if self._card_hold_enabled and self._held_card_id is not None:
            piece = event.text.strip()
            if not piece:
                return None
            self._queued_turns.append(
                _QueuedTurn(event=event, text=piece, kind=classify(event), t0_ms=t0_ms)
            )
            if not self._held_customer_said_more:
                self._held_customer_said_more = True
                await self._notify_hold_state(self._held_card_id, True, True)
            self._schedule_call_state(event.end_ms)
            return None

        # Buffer half-finished sentences instead of flashing premature cards.
        if is_half_finished_sentence(event.text):
            piece = event.text.strip()
            self._pending_fragment = (
                f"{self._pending_fragment} {piece}".strip() if self._pending_fragment else piece
            )
            if len(self._pending_fragment) > 600:
                self._pending_fragment = self._pending_fragment[-600:]
            return None

        fragment = self._pending_fragment
        kind = classify(event)
        if kind is None and fragment and not is_pure_filler(event.text):
            stitched = TranscriptEvent(
                speaker=event.speaker,
                text=f"{fragment} {event.text.strip()}".strip(),
                final=True,
                start_ms=event.start_ms,
                end_ms=event.end_ms,
            )
            kind = classify(stitched)
        if kind is None:
            return None
        self._pending_fragment = ""

        now_ms = self.clock.now_ms()
        prev = self._active_pending
        if (
            prev is not None
            and prev.task is not None
            and not prev.task.done()
            and prev.writer is None
            and not prev.holding_sent
        ):
            prev.aborted = True
            prev.task.cancel()
        if fragment:
            prompt_text = f"{fragment} {event.text.strip()}".strip()
        else:
            lead_in = (
                previous.text.strip()
                if previous is not None
                and previous.speaker == "customer"
                and event.speaker == "customer"
                and (classify(previous) or "statement") == "statement"
                and len(previous.text) <= LEAD_IN_MAX_CHARS
                and event.start_ms - previous.end_ms <= LEAD_IN_GAP_MS
                else ""
            )
            prompt_text = f"{lead_in} {event.text.strip()}" if lead_in else event.text
        turn = _Turn(
            turn_id=self.new_id(),
            event=event,
            prompt_text=prompt_text,
            kind=kind,
            t0_ms=t0_ms,
            stt_final_ms=max(now_ms - t0_ms, 0),
            language=self.language_for(event.text),
        )
        self._start_turn(turn)
        self._schedule_call_state(event.end_ms)
        return turn.turn_id

    @property
    def held_card_id(self) -> str | None:
        return self._held_card_id

    @property
    def is_card_held(self) -> bool:
        return self._held_card_id is not None

    @property
    def customer_said_more(self) -> bool:
        return self._held_customer_said_more

    def _start_turn(self, turn: _Turn) -> None:
        handle = _PendingTurnHandle(turn_id=turn.turn_id, turn=turn)
        task = asyncio.create_task(self._run_turn(turn, handle))
        handle.task = task
        self._active_pending = handle
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def _schedule_call_state(self, end_ms: int) -> None:
        # C5: async call-state rewrite after each customer turn, never on the 1.5 s card path.
        if self._call_state_enabled and self.company.ai_answers_allowed:
            with contextlib.suppress(KeyError):
                if self._prompts.get(
                    "call_state", PromptContext(company_id=self.company.company_id)
                ):
                    self._call_state.schedule_update(self._context(end_ms))

    async def _notify_hold_state(self, card_id: str, held: bool, customer_said_more: bool) -> None:
        if self._on_hold_state is not None:
            await self._on_hold_state(card_id, held, customer_said_more)

    def _cancel_hold_timeout(self) -> None:
        task = self._hold_timeout_task
        self._hold_timeout_task = None
        if task is not None and not task.done() and task is not asyncio.current_task():
            task.cancel()

    def _arm_hold_timeout(self, card_id: str) -> None:
        self._cancel_hold_timeout()
        if self._card_release != "timeout":
            return
        timeout_ms = self._card_release_seconds * 1000

        async def _auto_release() -> None:
            await self.clock.sleep(timeout_ms)
            if self._held_card_id == card_id:
                await self.got_it(card_id)

        self._hold_timeout_task = asyncio.create_task(_auto_release())

    async def _on_card_emitted(self, card_id: str, turn_id: str) -> None:
        if not self._card_hold_enabled:
            return
        if self._held_card_id is not None and self._held_turn_id == turn_id:
            # Late answer replacing a holding card of the same turn preserves queued turns.
            self._held_card_id = card_id
            self._arm_hold_timeout(card_id)
            await self._notify_hold_state(card_id, True, self._held_customer_said_more)
            return
        self._held_card_id = card_id
        self._held_turn_id = turn_id
        self._held_customer_said_more = False
        self._arm_hold_timeout(card_id)
        await self._notify_hold_state(card_id, True, False)

    async def got_it(self, card_id: str | None = None) -> bool:
        """Release the held card (D-165) and immediately process any queued customer turns."""
        if not self._card_hold_enabled or self._held_card_id is None:
            return False
        if card_id is not None and card_id != self._held_card_id:
            return False
        released_id = self._held_card_id
        released_turn_id = self._held_turn_id
        self._cancel_hold_timeout()
        self._held_card_id = None
        self._held_turn_id = None
        self._held_customer_said_more = False
        pending = self._active_pending
        if (
            pending is not None
            and pending.turn_id == released_turn_id
            and pending.writer is None
            and not pending.aborted
            and pending.task is not None
            and not pending.task.done()
        ):
            # The agent moved on from the holding line: a late answer would replace the next
            # card, so it is dropped, and the question still goes to the manager (R2 step 4).
            pending.aborted = True
            pending.task.cancel()
            if pending.holding_sent and pending.turn is not None:
                await self._escalate(pending.turn)
        await self._notify_hold_state(released_id, False, False)

        if not self._queued_turns:
            return True
        queued = list(self._queued_turns)
        self._queued_turns.clear()

        combined = " ".join(q.text for q in queued if q.text).strip()
        if self._pending_fragment:
            combined = f"{self._pending_fragment} {combined}".strip()
            self._pending_fragment = ""
        if not combined:
            return True
        if is_half_finished_sentence(combined):
            self._pending_fragment = combined
            return True

        kinds: list[TurnKind] = [q.kind for q in queued if q.kind is not None]
        kind: TurnKind | None
        if kinds:
            best = max(kinds, key=_TURN_PRIORITY.__getitem__)
            kind = best
        elif any(not is_pure_filler(q.text) for q in queued):
            kind = classify(
                TranscriptEvent(
                    speaker="customer",
                    text=combined,
                    final=True,
                    start_ms=queued[0].event.start_ms,
                    end_ms=queued[-1].event.end_ms,
                )
            )
        else:
            kind = None
        if kind is None:
            return True

        release_now = self.clock.now_ms()
        hold_wait_ms = max(0, release_now - queued[0].t0_ms)
        last_event = queued[-1].event
        lookup_text = last_event.text if len(queued) == 1 else combined
        turn = _Turn(
            turn_id=self.new_id(),
            event=last_event,
            prompt_text=combined,
            kind=kind,
            t0_ms=release_now,
            stt_final_ms=0,
            language=self.language_for(combined),
            lookup_text=lookup_text,
            hold_wait_ms=hold_wait_ms,
        )
        self._start_turn(turn)
        return True

    @property
    def call_state(self) -> str:
        """Latest finished running call state (C5, read-only for CallStatePanel)."""
        return self._call_state.current

    async def close(self) -> None:
        hold_task = self._hold_timeout_task
        self._hold_timeout_task = None
        if hold_task is not None and not hold_task.done():
            hold_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await hold_task
        await self._call_state.close()
        for task in list(self._tasks):
            task.cancel()
        for task in list(self._tasks):
            with contextlib.suppress(asyncio.CancelledError):
                await task

    async def drain(self) -> None:
        """Wait until every in-flight turn has finished (replay and tests)."""
        # Only unfinished tasks: a finished task leaves `_tasks` in a done-callback, and awaiting
        # finished tasks never yields to the loop to run it (an endless busy loop otherwise).
        while pending := [t for t in self._tasks if not t.done()]:
            await asyncio.gather(*pending, return_exceptions=True)

    async def _run_turn(self, turn: _Turn, handle: _PendingTurnHandle | None = None) -> None:
        try:
            if handle is not None and handle.aborted:
                return
            card_type = CARD_FOR[turn.kind]
            started = self.clock.now_ms()
            if self._context_source_enabled("playbook"):
                # Contextual bypass gate sends only fresh, non-objection FAQs >= 0.72 straight to
                # the agent when `say` is allowed; everything else passes top NEAR_ENTRIES.
                query = turn.lookup_text if turn.lookup_text is not None else turn.event.text
                top = self._playbook.ranked(query, NEAR_ENTRIES)
                turn.lookup_ms = self.clock.now_ms() - started
                turn.nearest = [h for h in top if h.score > 0]
                recent_topics = {c.topic_id for c in self._recent_cards if c.topic_id}
                top_hit = top[0] if top else None
                recent_texts = {c.text.strip().casefold() for c in self._recent_cards}
                already_covered = (
                    top_hit is not None
                    and top_hit.entry.short_answer.strip().casefold() in recent_texts
                )
                if (
                    "say" in self._allowed_verdicts()
                    and top_hit is not None
                    and not already_covered
                    and can_bypass_to_playbook(
                        top_hit, turn_kind=turn.kind, recent_topics=recent_topics
                    )
                ):
                    hit_type: CardType = "answer" if turn.kind == "statement" else card_type
                    writer = _CardWriter(
                        self,
                        card_type=hit_type,
                        source="playbook",
                        label=None,
                        turn=turn,
                        presentation="say",
                        topic_id=top_hit.entry.id,
                    )
                    if handle is not None:
                        handle.writer = writer
                    await writer.delta(top_hit.entry.short_answer, done=True)
                    return
            if not self.company.ai_answers_allowed:
                if needs_answer(turn.kind):
                    if handle is not None:
                        handle.holding_sent = True
                    await self._holding(turn)
                    await self._escalate(turn)
                return
            await self._ai_turn(turn, card_type, handle=handle)
        finally:
            if handle is not None and self._active_pending is handle:
                self._active_pending = None

    async def _ai_turn(
        self, turn: _Turn, card_type: CardType, *, handle: _PendingTurnHandle | None = None
    ) -> None:
        """R2 for one turn. Whatever fails (provider, prompt, validation), the agent gets either
        a closed answer card or the holding line, and an unanswered question escalates once.
        `SKIP` or malformed output emits 0 cards, 0 holding, and 0 escalations."""
        result = RouteResult()
        writer: _CardWriter | None = None
        allowed = self._allowed_verdicts()

        async def suggest() -> Literal["answered", "skip", "no_answer"]:
            nonlocal writer
            parser = VerdictParser(
                banned=self._banned_phrases,
                call_id=self.call_id,
                allowed_verdicts=allowed,
            )

            async def _emit(chunk_text: str) -> None:
                nonlocal writer
                effective_type: CardType = "warning" if parser.kind == "warning" else card_type
                if writer is None:
                    writer = self._ai_writer(
                        turn,
                        effective_type,
                        result,
                        presentation=presentation_for_kind(parser.kind),
                    )
                    if handle is not None:
                        handle.writer = writer
                await writer.delta(chunk_text)

            request = self._request(turn)
            stream = self._router.stream(
                "suggest", request, company=self._routing, t0_ms=turn.t0_ms, result=result
            )
            async with contextlib.aclosing(stream) as chunks:
                async for chunk in chunks:
                    text = parser.feed(chunk.text)
                    if parser.verdict == "no_answer":
                        return "no_answer"
                    if parser.verdict == "skip":
                        return "skip"
                    if text:
                        await _emit(text)
            tail = parser.finish()
            if tail:
                await _emit(tail)
            self.verdict_cuts += parser.cuts
            self.verdict_strips += parser.strips
            if writer is None:
                return "no_answer" if parser.verdict == "no_answer" else "skip"
            await writer.delta("", done=True)
            return "answered"

        task = asyncio.create_task(suggest())
        holding_sent = False
        outcome: Literal["answered", "skip", "no_answer"] = "no_answer"
        try:
            # Statements and buying signals get no holding line: a late card still helps.
            asked = needs_answer(turn.kind)
            first_wait = self.holding_at_ms if asked else self.late_answer_until_ms
            finished = await self._wait(task, until_ms=turn.t0_ms + first_wait)
            if not finished and writer is None and asked:
                if handle is not None:
                    handle.holding_sent = True
                holding_sent = True
                await self._holding(turn)
                finished = await self._wait(task, until_ms=turn.t0_ms + self.late_answer_until_ms)
            if not finished and writer is not None:  # an answer is streaming: give it a hard cap
                finished = await self._wait(task, until_ms=turn.t0_ms + self.answer_hard_limit_ms)
            if finished:
                try:
                    outcome = task.result()
                except Exception:
                    outcome = "no_answer"
        finally:
            if not task.done():
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task
        if writer is not None and not writer.closed:
            await writer.delta("", done=True)  # close what the agent is reading; never retract
        if outcome == "no_answer" and needs_answer(turn.kind):
            if writer is None and not holding_sent:
                if handle is not None:
                    handle.holding_sent = True
                await self._holding(turn)
            await self._escalate(turn)

    def _ai_writer(
        self,
        turn: _Turn,
        card_type: CardType,
        result: RouteResult,
        *,
        presentation: Presentation = "say",
    ) -> _CardWriter:
        source: CardSource = "backup" if result.winner == "backup" else "ai"
        label = (
            self._local_badge
            if source != "backup" and self._local_badge
            else (
                self.company.escalation_label.get(turn.language)
                or self.company.escalation_label["en"]
            )
        )
        return _CardWriter(
            self,
            card_type=card_type,
            source=source,
            label=label,
            turn=turn,
            result=result,
            presentation=presentation,
        )

    async def _wait(
        self, task: asyncio.Task[Literal["answered", "skip", "no_answer"]], *, until_ms: int
    ) -> bool:
        """Wait for `task` until an absolute time; True if it finished (successfully or not)."""
        if task.done():
            return True
        timer = asyncio.create_task(self.clock.sleep(until_ms - self.clock.now_ms()))
        try:
            await asyncio.wait({task, timer}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            timer.cancel()
        return task.done()

    async def _holding(self, turn: _Turn) -> None:
        variants = self.company.holding_lines.get(turn.language)
        if variants:
            text = variants[self._holding_line_index % len(variants)]
            self._holding_line_index += 1
        else:
            text = self.company.holding_line.get(turn.language) or self.company.holding_line["en"]
        writer = _CardWriter(self, card_type="holding", source="holding", label=None, turn=turn)
        await writer.delta(text, done=True)

    async def _escalate(self, turn: _Turn) -> None:
        key = question_hash(turn.prompt_text)
        if key in self._escalated:
            return
        self._escalated.add(key)
        await self._on_escalation(
            Escalation(
                call_id=self.call_id,
                company_id=self.company.company_id,
                question=turn.prompt_text,
                question_hash=key,
                language=turn.language,
                transcript_excerpt=self._context(turn.event.end_ms),
                at_ms=turn.t0_ms,
            )
        )

    def _context(self, until_ms: int) -> str:
        lines = [
            f"{'Customer' if e.speaker == 'customer' else 'Agent'}: {e.text}"
            for e in self._events
            if until_ms - CONTEXT_WINDOW_MS <= e.end_ms <= until_ms
        ]
        return "\n".join(lines)

    def _record_recent_card(
        self, presentation: str, text: str, *, topic_id: str | None = None
    ) -> None:
        self._recent_cards.append(
            _RecentCard(presentation=presentation, text=text, topic_id=topic_id)
        )

    def _recent_cards_text(self) -> str:
        if not self._recent_cards:
            return "(none yet)"
        return "\n".join(f"- [{c.presentation}] {c.text}" for c in self._recent_cards)

    def _allowed_verdicts(self) -> tuple[str, ...]:
        verdicts = dict(self.company.engine_config.get("verdicts") or {})
        active = tuple(k for k in SUGGEST_VERDICT_KEYS if verdicts.get(k, True))
        return active or ("skip",)

    def _company_addendum_for(self, key: str) -> str:
        modes = dict(self.company.engine_config.get("prompt_mode") or {})
        mode = modes.get(key)
        text = str(self.company.company_addendum.get(key) or "").strip()
        if mode == "addendum" or (key not in modes and bool(text)):
            return text
        return ""

    def _request(self, turn: _Turn) -> LLMRequest:
        def _clean(value: str) -> str:
            return value.replace(TURN_MARKER, " ")

        use_playbook = self._context_source_enabled("playbook")
        use_dna = self._context_source_enabled("company_dna")
        use_game_plan = self._context_source_enabled("game_plan")
        use_call_state = self._context_source_enabled("call_state")
        playbook_text = _clean(match_text(turn.nearest)) if use_playbook else ""
        memory_rules = self._load_style_memory_once()
        game_plan = _clean(self._load_game_plan_once()) if use_game_plan else ""
        tone_value = (
            f"{self.agent_tone} — {self._how_we_talk}" if self._how_we_talk else self.agent_tone
        )
        dna_text = (
            _clean(self.company.dna or self.company.context or "(none)") if use_dna else "(none)"
        )
        addendum_text = _clean(self._company_addendum_for(self.prompts_key) or "(none)")
        allowed = self._allowed_verdicts()
        variables = {
            "company.name": _clean(self.company.name),
            "company.dna": dna_text,
            "company.override_prompt": addendum_text,
            "company.tone": _clean(self.company.tone),
            "company.call_goal": _clean(self.company.call_goal),
            "company.context": (
                _clean(self.company.context or self.company.dna or "(none)")
                if use_dna
                else "(none)"
            ),
            "agent.tone": _clean(tone_value),
            "tone.banned": _clean(", ".join(self._banned_phrases[:50]) or "(none)"),
            "agent.style_memory": _clean("\n".join(f"- {r}" for r in memory_rules) or "(none)"),
            "call.game_plan": game_plan or "(none)",
            "call.context_brief": _clean(self._context_brief or "(none)"),
            "call.vertical": (
                format_vertical(self.vertical)
                if self._context_source_enabled("vertical")
                else "(none)"
            ),
            "call.allowed_verdicts": ", ".join(v.upper() for v in allowed),
            "call.state": (
                _clean(self._call_state.current or "(none yet)") if use_call_state else "(none yet)"
            ),
            "playbook.match": playbook_text or "(none)",
            "call.recent_cards": _clean(self._recent_cards_text()),
            "transcript.last_60s": _clean(self._context(turn.event.end_ms)),
            "turn.kind": turn.kind,
            "turn.text": _clean(turn.prompt_text),
            # D-159: Regenerate runs only in the client engine; the worker never regenerates.
            "turn.regenerate": "no",
            "card.language": LANGUAGE_NAME.get(turn.language, turn.language),
        }
        ctx = PromptContext(company_id=self.company.company_id)
        rendered = self._prompts.render(self.prompts_key, ctx, variables)
        settings = self._router.resolve("suggest", self._routing).settings
        system, user = split_turn(rendered.text)
        return LLMRequest(
            system=system,
            messages=[Message(role="user", content=user)],
            max_tokens=int(settings.get("max_tokens", 120)),
            temperature=float(settings.get("temperature", 0.2)),
            cacheable_prefix=system,
            settings=dict(settings),
        )
