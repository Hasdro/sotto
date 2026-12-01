"""Tests for configurable bilingual VAD thresholds and EN/AR mid-thought detection."""

from __future__ import annotations

import math
import struct
from collections.abc import AsyncIterator

import pytest

from sotto_worker.clock import RealClock
from sotto_worker.company import default_engine_config
from sotto_worker.contracts import STTOptions, TranscriptEvent
from sotto_worker.router import StageRoute
from sotto_worker.server.audio import (
    DEFAULT_COMPLETE_SILENCE_MS,
    DEFAULT_FLUSH_AFTER_MS,
    DEFAULT_MID_THOUGHT_SILENCE_MS,
    FRAME_MS,
    CustomerAudio,
    EndOfTurnVAD,
    VadThresholds,
    mid_thought,
    vad_thresholds_from_engine_config,
)


def _tone(ms: int, amplitude: int = 4000) -> bytes:
    return b"".join(
        struct.pack("<h", int(amplitude * math.sin(2 * math.pi * 220 * i / 16000)))
        for i in range(16 * ms)
    )


def _silence(ms: int) -> bytes:
    return b"\x00\x00" * 16 * ms


def _frames(pcm: bytes) -> list[bytes]:
    size = 32 * FRAME_MS
    return [pcm[i : i + size] for i in range(0, len(pcm), size)]


def test_vad_thresholds_resolve_defaults_and_engine_config_overrides() -> None:
    defaults = vad_thresholds_from_engine_config(None)
    assert defaults == VadThresholds(
        complete_silence_ms=DEFAULT_COMPLETE_SILENCE_MS,
        mid_thought_silence_ms=DEFAULT_MID_THOUGHT_SILENCE_MS,
        flush_after_ms=DEFAULT_FLUSH_AFTER_MS,
    )
    assert (
        defaults.complete_silence_ms,
        defaults.mid_thought_silence_ms,
        defaults.flush_after_ms,
    ) == (
        350,
        650,
        1500,
    )

    cfg = default_engine_config()
    cfg["timing"] = {
        "complete_silence_ms": 420,
        "mid_thought_silence_ms": 780,
        "flush_after_ms": 1800,
    }
    custom = vad_thresholds_from_engine_config(cfg)
    assert (custom.complete_silence_ms, custom.mid_thought_silence_ms, custom.flush_after_ms) == (
        420,
        780,
        1800,
    )

    vad = EndOfTurnVAD.from_engine_config(cfg)
    changes = [vad.feed(f) for f in _frames(_silence(100) + _tone(400) + _silence(500))]
    assert changes.count("start") == 1
    assert changes.count("end") == 1
    end_ms = changes.index("end") * FRAME_MS
    assert 500 + 400 <= end_ms <= 500 + 440


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("My wife worries about the", True),
        ("We need something fast,", True),
        ("أبي النظام عشان", True),
        ("السعر مناسب بس", True),
        ("نبي الربط يعني", True),
        ("لو سمحت عشن", True),
        ("عندنا فريق مبيعات و", True),
        ("ممكن الشهر الجاي أو", True),
        ("بصراحة مهم لأن", True),
        ("نقدر نبدأ لو", True),
        ("ننتظر الموافقة حتى", True),
        ("نوقع العقد إذا", True),
        ("نحتاج دعم فني، علاوة", True),
        ("السعر غالي شوي،", True),
        ("كم سعر الباقة السنوية؟", False),
        ("تم الإرسال.", False),
        ("", False),
    ],
)
def test_mid_thought_supports_arabic_connectors_and_punctuation(text: str, expected: bool) -> None:
    assert mid_thought(text) is expected


async def test_customer_audio_uses_engine_config_vad_thresholds() -> None:
    import asyncio

    class _InstantSTT:
        provider = "scripted"
        model = "m"

        def __init__(self) -> None:
            self._forced = asyncio.Event()

        async def transcribe(
            self, audio: AsyncIterator[bytes], opts: STTOptions
        ) -> AsyncIterator[TranscriptEvent]:
            async def _drain() -> None:
                async for _ in audio:
                    pass

            reader = asyncio.ensure_future(_drain())
            await self._forced.wait()
            yield TranscriptEvent(opts.speaker, "أبي الباقة عشان", True, 0, 300)
            await reader

        async def finalize(self) -> bool:
            self._forced.set()
            return True

    turns: list[str] = []

    async def on_turn(ev: TranscriptEvent, _t0: int) -> None:
        turns.append(ev.text)

    async def noop(_v: str) -> None:
        return None

    cfg = default_engine_config()
    cfg["timing"] = {
        "complete_silence_ms": 350,
        "mid_thought_silence_ms": 650,
        "flush_after_ms": 1500,
    }
    audio = CustomerAudio(
        routes=[StageRoute("scripted", "m")],
        clock=RealClock(),
        on_turn=on_turn,
        on_partial=noop,
        on_notice=noop,
        make=lambda _r: _InstantSTT(),
        engine_config=cfg,
    )
    audio.start()
    for f in _frames(_tone(400) + _silence(750)):
        audio.push(f)
        await asyncio.sleep(FRAME_MS / 1000)
    await asyncio.sleep(0.05)
    await audio.stop()
    assert turns == ["أبي الباقة عشان"]


def test_mid_thought_treats_ellipsis_as_open_thought_not_sentence_end() -> None:
    from sotto_worker.server.audio import SENTENCE_END

    assert SENTENCE_END.search("We are ready.") is not None
    assert SENTENCE_END.search("We want to look at...") is None
    assert SENTENCE_END.search("Wait..") is None
    assert mid_thought("We want to look at...") is True
    assert mid_thought("Wait...") is True
    assert mid_thought("We are ready.") is False
