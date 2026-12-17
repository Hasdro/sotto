"""Selling vertical (D-158) rendered for `{{call.vertical}}`. Mirrors
`packages/engine/src/vertical.ts` exactly: the replay and the live app see the same text."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

TURN_MARKER = "---turn---"


def _one_line(value: object) -> str:
    return " ".join(str(value or "").split())


def format_vertical(v: Mapping[str, Any] | None) -> str:
    name = _one_line(v.get("name")) if v else ""
    if not v or not name:
        return "(none)"
    lines = [f"Vertical: {name}"]
    about = _one_line(v.get("description"))
    if about:
        lines.append(f"About: {about}")
    for m in v.get("metadata") or []:
        key, value = _one_line(m.get("key")), _one_line(m.get("value"))
        if key and value:
            lines.append(f"- {key}: {value}")
    steer = _one_line(v.get("prompt"))
    if steer:
        lines.append(f"How to steer: {steer}")
    return "\n".join(lines).replace(TURN_MARKER, " ")
