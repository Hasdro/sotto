"""Runs the node:test unit tests for the owner console's pure JS helpers."""

from __future__ import annotations

import asyncio
import re
import shutil
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


async def _run_node(node: str) -> tuple[int, str]:
    proc = await asyncio.create_subprocess_exec(
        node,
        "--test",
        "tests/owner_js/*.test.cjs",
        cwd=ROOT,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
    )
    out, _ = await asyncio.wait_for(proc.communicate(), timeout=120)
    return proc.returncode or 0, out.decode()


def test_owner_js_unit_tests_pass() -> None:
    node = shutil.which("node")
    if node is None:
        pytest.fail("node is required to run the owner console JS tests")
    code, output = asyncio.run(_run_node(node))
    assert code == 0, output
    match = re.search(r"^\D*pass (\d+)$", output, re.MULTILINE)
    assert match is not None, output
    assert int(match.group(1)) >= 1, output
