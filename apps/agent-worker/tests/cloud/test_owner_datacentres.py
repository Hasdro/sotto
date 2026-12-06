"""SS-204: one data-centre list in owner/datacentres.js, rendered into all three pickers."""

from __future__ import annotations

import re

from starlette.testclient import TestClient


def test_datacentres_js_is_served_with_the_owner_policy(client: TestClient) -> None:
    r = client.get("/owner/datacentres.js")
    assert r.status_code == 200
    assert "script-src 'self'" in r.headers["content-security-policy"]
    assert "DATA_CENTRES" in r.text


def test_console_has_no_inline_data_centre_options_and_loads_the_list_first(
    client: TestClient,
) -> None:
    html = client.get("/owner").text
    assert "zoho.eu" not in html
    assert '<option value="us"' not in html
    for picker in ("dcDc", "ovrDc", "zohoDc"):
        m = re.search(rf'<select id="{picker}"([^>]*)></select>', html)
        assert m is not None, picker
        assert "data-dc-picker" in m.group(1)
    dc = html.index('src="/owner/datacentres.js"')
    assert dc < html.index('src="/owner/owner.js"')
    assert dc < html.index('src="/owner/platform.js"')
