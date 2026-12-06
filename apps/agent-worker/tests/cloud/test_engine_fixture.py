"""The TypeScript engine's test fixture matches the seed and the worker (D-022)."""

from __future__ import annotations

import importlib.util
from pathlib import Path


def test_engine_fixture_is_up_to_date() -> None:
    path = Path(__file__).resolve().parents[2] / "scripts" / "gen_engine_fixture.py"
    spec = importlib.util.spec_from_file_location("gen_engine_fixture", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.main(["--check"]) == 0, "run `pnpm gen`"


def test_parity_cases_cover_stitching_and_verdicts() -> None:
    import json

    from sotto_worker.runtime import REPO_ROOT

    path = REPO_ROOT / "packages" / "engine" / "src" / "__tests__" / "bundle.json"
    cases = {c["name"]: c for c in json.loads(path.read_text(encoding="utf-8"))["parity"]}
    stitched = cases["short statement within 4000 ms is stitched"]
    assert stitched["turns"][-1] == "We saw your ad. It was on Instagram last week."
    assert cases["gap after 4000 ms is not stitched"]["turns"][-1] == (
        "It was on Instagram last week."
    )
    assert cases["SKIP shows no card"]["cards"] == []
    assert cases["agent speech neither stitches nor triggers a card"]["turns"] == [
        "We saw your ad.",
        "It was on Instagram last week.",
    ]
    for case in cases.values():
        assert case["turns"] == case["expect_turns"]
