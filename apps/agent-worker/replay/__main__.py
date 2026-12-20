"""`pnpm replay`: R1 latency, R4 separation, C7 quality, anti-nonsense, cache, cost, and bake-off.

- Golden calls (test-calls/*.json + audio outside git) need the audio replay with real STT,
  which is not built yet: if any exist this exits 1 rather than pretend.
- Until then `--all` runs the SYNTHETIC replay over seed/demo/calls and gates on its results.
- `--live` (`pnpm replay:live`, keys from the Mac's `.env`): checks model IDs against each
  provider's model list, then replays the demo calls (or `--bakeoff` / `--candidate` matrix)
  through the real models.
"""

import argparse
import asyncio
import os
import sys
from collections.abc import Mapping, Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any

import httpx

from replay.live import (
    check_model_ids,
    default_bakeoff_candidates,
    format_bakeoff_summary,
    format_checks,
    parse_candidate,
    replay_live,
    run_bakeoff,
)
from replay.synthetic import (
    R1_P95_MS,
    LatencyProfile,
    format_hold,
    format_report,
    replay_hold_wait_drill,
    replay_local_stub,
    replay_synthetic,
)
from sotto_worker.adapters.factory import has_credentials, key_env
from sotto_worker.company import DEFAULT_PACE, DEFAULT_TIMING_MS
from sotto_worker.router import RoutingConfig
from sotto_worker.runtime import DEMO, SEED
from sotto_worker.scenarios import load_all
from sotto_worker.server.catalog import Catalog

DEFAULT_CALLS_DIR = Path(__file__).resolve().parents[3] / "test-calls"
LIVE_FINAL_AFTER_T0_MS = 350  # simulated end-of-turn 250 + final STT 100 (ARCHITECTURE §4)


def seed_vertical(name: str) -> dict[str, Any] | None:
    """The first seed vertical with this name (case-insensitive), from seed/verticals/*.yaml."""
    import yaml

    want = name.strip().lower()
    for path in sorted((SEED / "verticals").glob("*.yaml")):
        for item in yaml.safe_load(path.read_text(encoding="utf-8")) or []:
            if str(item.get("name", "")).strip().lower() == want:
                return dict(item)
    return None


def pace_profile(seed: int, step: int) -> LatencyProfile:
    """D-159: the seeded pace table at `step`. The R1 clock starts after the extra wait the step
    chose (`pace_wait_ms`), so a slower step leaves step 3's end-of-turn inside R1 unchanged; a
    faster step shortens it."""
    base = LatencyProfile(seed=seed)
    row = DEFAULT_PACE["steps"][step - 1]
    complete = DEFAULT_TIMING_MS["complete_silence_ms"]
    delta = round(complete * float(row["multiplier"])) - complete
    return replace(
        base,
        pace_step=step,
        pace_wait_ms=max(0, delta),
        final_after_t0_ms=base.final_after_t0_ms + min(0, delta),
        min_card_ms=int(row["min_card_ms"]),
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pnpm replay")
    parser.add_argument(
        "--all", action="store_true", help="golden calls (if any) + synthetic calls"
    )
    parser.add_argument("--calls-dir", type=Path, default=DEFAULT_CALLS_DIR)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument(
        "--pace",
        type=int,
        choices=range(1, 6),
        default=3,
        help="D-159 pace bar step (1 fast talker … 5 lots of pauses; 3 = today's timings)",
    )
    parser.add_argument(
        "--live", action="store_true", help="real models from .env keys (P2.3 / Slice 8 bake-off)"
    )
    parser.add_argument(
        "--bakeoff",
        action="store_true",
        help="with --live, compare default candidate suggest routes side-by-side",
    )
    parser.add_argument(
        "--candidate",
        action="append",
        default=[],
        help="candidate spec for --live bake-off: 'default', 'backup', or 'vendor:model[:k=v]'",
    )
    parser.add_argument(
        "--vertical",
        default=None,
        help="D-158: run with this seed vertical (by name, from seed/verticals/) in the prompt",
    )
    args = parser.parse_args(argv)
    vertical = seed_vertical(args.vertical) if args.vertical else None
    if args.vertical and vertical is None:
        print(f"replay: no seed vertical named {args.vertical!r}")
        return 2
    if args.live:
        return asyncio.run(
            run_live(os.environ, candidates=args.candidate, bakeoff=args.bakeoff, vertical=vertical)
        )

    labels = sorted(args.calls_dir.glob("*.json"))
    if labels:
        print(
            f"replay: {len(labels)} golden call(s) found, but the audio replay (real STT on the "
            "customer track) is not built yet (P2.8 follow-up). Failing rather than pretending."
        )
        return 1
    print("replay: no golden calls yet (P0.5); running the synthetic replay only.\n")
    if vertical is not None:
        print(f"replay: selling vertical {vertical['name']!r} in every suggest prompt (D-158)\n")
    calls = load_all(DEMO / "calls")
    profile = pace_profile(args.seed, args.pace)
    report = asyncio.run(replay_synthetic(calls, profile, vertical=vertical))
    print(format_report(report, profile))
    # R2 drill: every provider down. Each turn that needs a card must still show one by 1500 ms.
    outage = asyncio.run(
        replay_synthetic(calls, replace(profile, providers_down=True), vertical=vertical)
    )
    outage_ok = outage.summary.p95_ms <= 1500 and not outage.unmet_expectations
    holding = sum(1 for r in outage.records if r.source == "holding")
    print(
        f"\nR2 drill, all providers down: {outage.cards} cards, p95 {outage.summary.p95_ms} ms, "
        f"holding {holding}: {'PASS' if outage_ok else 'FAIL'}"
    )
    local_stub = asyncio.run(replay_local_stub())
    print(
        f"\nD-096 local stub drill: {'; '.join(local_stub.details)}: "
        f"{'PASS' if local_stub.passed else 'FAIL'}"
    )
    hold_drill = asyncio.run(replay_hold_wait_drill(seed=args.seed))
    print(
        f"\nD-165 10s hold-wait drill: {hold_drill.cards} cards, hold_wait_ms "
        f"{hold_drill.hold_wait_ms} ms, p95 from release {hold_drill.p95_ms} ms, "
        f"queued combined={hold_drill.queued_combined}: "
        f"{'PASS' if hold_drill.passed else 'FAIL'}"
    )
    # D-165: the same calls with an agent who waits 10 s before every "Got it". Customer turns
    # said meanwhile are queued and answered on release; R1 is measured from the release.
    waited_profile = replace(profile, got_it_delay_ms=10_000)
    waited = asyncio.run(replay_synthetic(calls, waited_profile, vertical=vertical))
    waited_ok = (
        waited.summary.p95_ms <= R1_P95_MS
        and waited.agent_triggered == 0
        and bool(waited.hold_waits)
    )
    print(
        f"\nD-165 agent waits 10 s before each Got it: {waited.cards} cards, p50 "
        f"{waited.summary.p50_ms} / p95 {waited.summary.p95_ms} ms from release, "
        f"R4 agent-triggered {waited.agent_triggered}; {format_hold(waited, waited_profile)}: "
        f"{'PASS' if waited_ok else 'FAIL'}"
    )
    gates = (report.passed, outage_ok, local_stub.passed, hold_drill.passed, waited_ok)
    return 0 if all(gates) else 1


async def run_live(
    env: Mapping[str, str],
    *,
    candidates: Sequence[str] = (),
    bakeoff: bool = False,
    vertical: Mapping[str, Any] | None = None,
) -> int:
    config = RoutingConfig.load(SEED / "models" / "default.yaml")
    calls = load_all(DEMO / "calls")

    if bakeoff or candidates:
        catalog = Catalog.load(SEED / "models" / "providers.yaml")
        specs = (
            [parse_candidate(c, catalog, config) for c in candidates]
            if candidates
            else default_bakeoff_candidates(config, catalog)
        )
        if candidates:
            missing = [
                f"{spec.label} ({key_env(spec.route) or 'credentials'})"
                for spec in specs
                if not has_credentials(spec.route, env)
            ]
            if missing:
                print(
                    "replay --live: missing credentials for candidate(s): "
                    + ", ".join(missing)
                    + ". Put them in .env at the repo root."
                )
                return 1
        elif not any(has_credentials(spec.route, env) for spec in specs):
            needed = ", ".join(sorted({k for s in specs if (k := key_env(s.route))}))
            print(
                f"replay --live: none of the bake-off keys ({needed}) are set. "
                "Put them in .env at the repo root."
            )
            return 1

        check_stages = {k: v for k, v in config.stages.items() if k != "suggest"}
        for idx, spec in enumerate(specs):
            check_stages["suggest" if idx == 0 else f"candidate_{idx}"] = spec.route
        async with httpx.AsyncClient() as client:
            checks = await check_model_ids(RoutingConfig(stages=check_stages), env, client)
        print("Model IDs in seed/models/default.yaml & candidates vs each provider's model list:\n")
        print(format_checks(checks) + "\n")
        if any(c.status not in ("ok", "no key") for c in checks):
            print("FAIL: fix the model IDs above before the live replay.")
            return 1

        results = await run_bakeoff(
            calls,
            env,
            specs,
            base_config=config,
            final_after_t0_ms=LIVE_FINAL_AFTER_T0_MS,
            vertical=vertical,
        )
        print(format_bakeoff_summary(results))
        ran = [res for res in results if not res.skipped_reason]
        return 0 if ran and any(res.report.passed for res in ran) else 1

    primary = config.stages["suggest"]
    if not has_credentials(primary, env):
        print(f"replay --live: {key_env(primary)} is not set. Put it in .env at the repo root.")
        return 1
    async with httpx.AsyncClient() as client:
        checks = await check_model_ids(config, env, client)
    print("Model IDs in seed/models/default.yaml vs each provider's live model list:\n")
    print(format_checks(checks) + "\n")
    if any(c.status not in ("ok", "no key") for c in checks):
        print("FAIL: fix the model IDs above before the live replay.")
        return 1

    report = await replay_live(
        calls, env, final_after_t0_ms=LIVE_FINAL_AFTER_T0_MS, vertical=vertical
    )
    header = (
        "LIVE replay (scripted text calls, REAL models on a real clock, simulated end-of-turn "
        f"+ STT {LIVE_FINAL_AFTER_T0_MS} ms). A model-latency smoke test, not the golden-call "
        "R1 gate."
    )
    print(format_report(report, LatencyProfile(), header=header, kind="live smoke test"))
    return 0 if report.passed else 1


if __name__ == "__main__":
    sys.exit(main())
