---
key: learned_instructions
version: 2
scope: platform
stage: suggest
description: Retired standalone prompt append (Slice 4) — learned style rules now enter suggest.md explicitly via {{agent.style_memory}}.
variables:
  - learning.instructions
---
Retired standalone append (kept for registry compatibility; active calls pass `agent.style_memory` inside `suggest.md`):
{{learning.instructions}}
