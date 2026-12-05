"""SS-101: a live stage only takes a model whose last benchmark passed and is fresh."""

from __future__ import annotations

import pytest

from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.owner import platform
from sotto_worker.cloud.store import CloudError, CloudStore

DAY_MS = 86_400_000


def _bench(store: CloudStore, model: str, p95_ms: int, age_days: int) -> None:
    platform.record_benchmark(
        store,
        provider_id="groq",
        model=model,
        stage="suggest",
        p50_ms=400,
        p95_ms=p95_ms,
        samples=40,
        source="replay-live",
    )
    aged = platform.now_ms() - age_days * DAY_MS
    with store._tx() as db:
        db.execute("UPDATE model_benchmarks SET at = ? WHERE model = ?", (aged, model))


def test_a_no_benchmark_blocks_live_stage(store: CloudStore) -> None:
    with pytest.raises(CloudError) as e:
        platform.require_fresh_benchmark(store, "suggest", "groq", "unseen")
    assert e.value.code == "benchmark_failed"
    assert "suggest" in str(e.value)
    assert "no passing benchmark" in str(e.value)


def test_b_failed_benchmark_blocks_with_existing_message(store: CloudStore) -> None:
    _bench(store, "slow", 2100, 0)
    with pytest.raises(CloudError) as e:
        platform.require_fresh_benchmark(store, "suggest", "groq", "slow")
    assert e.value.code == "benchmark_failed"
    assert str(e.value) == ("its last benchmark missed R1 (p95 2100 ms); benchmark it again first")


def test_c_fresh_pass_allowed(store: CloudStore) -> None:
    _bench(store, "fast", 900, 1)
    platform.require_fresh_benchmark(store, "suggest", "groq", "fast")


def test_d_stale_pass_blocked(store: CloudStore) -> None:
    _bench(store, "old", 900, 15)
    with pytest.raises(CloudError) as e:
        platform.require_fresh_benchmark(store, "suggest", "groq", "old")
    assert e.value.code == "benchmark_failed"
    assert "suggest" in str(e.value)
    assert "benchmark is 15 days old" in str(e.value)


def test_e_non_live_stage_without_benchmark_allowed(store: CloudStore) -> None:
    platform.require_fresh_benchmark(store, "summary", "groq", "unseen")


def test_both_guards_use_the_gate(store: CloudStore, seed: Seed) -> None:
    with pytest.raises(CloudError) as e:
        platform.write_route(store, seed, "suggest", "groq", "openai/gpt-oss-20b", actor=None)
    assert "no passing benchmark" in str(e.value)
