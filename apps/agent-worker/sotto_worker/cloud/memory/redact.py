"""Personal data redaction for style memory feedback (Round 4, A3, R11).

Strips keys, emails, phone numbers, prices, URLs, card/account/ID numbers, addresses and customer
names before feedback is persisted or sent to the merge model. The patterns come from the
canonical spec `redaction.json` (RED-02, `pii` profile).
"""

from __future__ import annotations

import re

from sotto_worker.cloud.obs.log import apply_profile


def strip_personal_data(
    text: str | None,
    *,
    known_names: tuple[str, ...] = (),
) -> str | None:
    """Remove personal data (emails, phones, prices, URLs, keys, customer names)."""
    if text is None:
        return None
    out = " ".join(text.split())
    if not out:
        return None
    out = apply_profile(out, "pii")
    for name in known_names:
        cleaned = name.strip()
        if len(cleaned) >= 2:
            out = re.sub(rf"\b{re.escape(cleaned)}\b", "[redacted-name]", out, flags=re.IGNORECASE)
    return out.strip() or None
