"""Copy the canonical redaction spec to the places that cannot import from packages/shared.

packages/shared/schema/redaction.json is the source of truth (RED-02). The desktop app and the
worker package ship their own byte-identical copy; the parity tests fail when a copy is stale.
"""

import shutil
from pathlib import Path

WORKER = Path(__file__).resolve().parents[1]
ROOT = WORKER.parents[1]
CANONICAL = ROOT / "packages" / "shared" / "schema" / "redaction.json"
COPIES = (
    ROOT / "apps" / "desktop" / "redaction.json",
    WORKER / "sotto_worker" / "cloud" / "redaction.json",
)


def main() -> None:
    for copy in COPIES:
        shutil.copyfile(CANONICAL, copy)


if __name__ == "__main__":
    main()
