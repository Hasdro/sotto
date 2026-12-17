"""SS-401: the naming registry and the glossary.

The server names every feature, prompt and engine setting ({id, name, description}, from
seed/registry.json) for the owner console; the ids stay the stable keys. A glossary page explains
every decision (D-0NN) and requirement (R1) code a console page shows, and each shown code links
to its entry."""

from __future__ import annotations

import re
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud import features
from sotto_worker.cloud.app import FONT_DIR, OWNER_CSP
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.owner import platform
from sotto_worker.cloud.owner.routes import REGISTRY_FILE, load_registry
from sotto_worker.company import CLIENT_LLM_STAGES, STAGE_PARAM_KEYS
from sotto_worker.runtime import SEED
from tests.cloud.conftest import ORIGIN, SignUp

H = {"origin": ORIGIN}
OWNER_DIR = FONT_DIR.parent
GLOSSARY = "/owner/glossary.html"
CODE = re.compile(r"\b(D-\d{3}|R\d{1,2}a?)\b")
# The codes the SS-401 evidence names, and R4 (a failed prompt test cites it).
NAMED_CODES = {"D-059", "D-060", "D-061", "D-064", "D-067", "D-068", "D-095", "R1", "R4"}


def _resolve(reg: dict[str, Any], key: str) -> dict[str, Any] | None:
    """What the console shows for an engine key: its entry, or a pattern's name plus the rest."""
    for e in reg["engine_settings"]:
        if e["id"] == key:
            return dict(e)
    for p in reg["engine_patterns"]:
        if key.startswith(p["prefix"]) and len(key) > len(p["prefix"]):
            rest = key.removeprefix(p["prefix"])
            return {"id": key, "name": f"{p['name']}: {rest}", "description": p["description"]}
    return None


def _seed_prompt_keys() -> set[str]:
    keys = set()
    for path in (SEED / "prompts").glob("*.md"):
        if path.name == "README.md":
            continue
        front = path.read_text(encoding="utf-8").split("---\n", 2)[1]
        match = re.search(r"^key:\s*(\S+)", front, re.MULTILINE)
        assert match, path
        keys.add(match.group(1))
    return keys


def _all_engine_keys(seed: Seed) -> set[str]:
    keys = set(
        platform._ordered_engine_keys(seed, platform_layer={}, include_company_prompt_modes=True)
    )
    keys |= {f"stage_params.{s}.{p}" for s in CLIENT_LLM_STAGES for p in STAGE_PARAM_KEYS}
    keys |= {f"company_prompt_addendum.{k}" for k in seed.prompts}
    return keys


@pytest.fixture
def registry(owner: TestClient) -> dict[str, Any]:
    r = owner.get("/api/owner/registry")
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return dict(r.json())


# --- the registry ---------------------------------------------------------------------------------
def test_registry_is_owner_only(client: TestClient, sign_up: SignUp) -> None:
    assert client.get("/api/owner/registry").status_code == 401
    admin = sign_up()
    assert client.get("/api/owner/registry", headers={**H, **admin["auth"]}).status_code == 401


def test_registry_lives_in_seed_data_next_to_the_prompts() -> None:
    assert REGISTRY_FILE == SEED / "registry.json"
    assert REGISTRY_FILE.is_file()


def test_every_feature_in_the_catalog_has_an_entry(registry: dict[str, Any]) -> None:
    ids = [f["id"] for f in registry["features"]]
    assert sorted(ids) == sorted(features.FEATURE_IDS)
    # + call_verticals (D-158), call_pace (D-159)
    assert len(ids) == len(features.FEATURE_IDS) == 34
    groups = registry["feature_groups"]
    assert groups, "the console groups features in this order"
    for f in registry["features"]:
        assert set(f) >= {"id", "name", "description", "group"}, f
        assert f["group"] in groups, f


def test_every_prompt_key_in_seed_prompts_has_an_entry(
    registry: dict[str, Any], seed: Seed
) -> None:
    ids = sorted(p["id"] for p in registry["prompts"])
    assert ids == sorted(_seed_prompt_keys()) == sorted(seed.prompts)


def test_every_stage_in_catalog_has_an_entry(registry: dict[str, Any], seed: Seed) -> None:
    stages = registry.get("stages") or []
    assert [s["id"] for s in stages] == list(seed.catalog.stages.keys())
    for s in stages:
        assert set(s) >= {"id", "name", "description"}, s
        assert s["name"] == seed.catalog.stages[s["id"]].label
        assert s["description"].strip()


def test_every_engine_setting_key_has_an_entry(registry: dict[str, Any], seed: Seed) -> None:
    missing = sorted(k for k in _all_engine_keys(seed) if _resolve(registry, k) is None)
    assert missing == []


def test_every_engine_key_the_console_lists_has_an_entry(
    owner: TestClient, sign_up: SignUp, registry: dict[str, Any]
) -> None:
    cid = sign_up()["company"]["id"]
    r = owner.patch(
        "/api/owner/engine-defaults",
        json={"context_sources.integration:hubspot": True},
        headers=H,
    )
    assert r.status_code == 200, r.text
    shown = [s["key"] for s in r.json()["settings"]]
    company = owner.get(f"/api/owner/companies/{cid}/engine-config?integration=pipedrive")
    assert company.status_code == 200, company.text
    shown += [s["key"] for s in company.json()["settings"]]
    assert "context_sources.integration:hubspot" in shown
    assert "context_sources.integration:pipedrive" in shown
    assert any(k.startswith("prompt_mode.") for k in shown)
    assert sorted(k for k in set(shown) if _resolve(registry, k) is None) == []
    hub = _resolve(registry, "context_sources.integration:hubspot")
    assert hub is not None
    assert hub["name"].endswith(": hubspot")


def test_names_are_human_labels_not_raw_keys(registry: dict[str, Any], seed: Seed) -> None:
    entries = [
        *registry["features"],
        *registry["prompts"],
        *(e for k in _all_engine_keys(seed) if (e := _resolve(registry, k))),
    ]
    for e in entries:
        key, name, desc = e["id"], e["name"], e["description"]
        last = key.rsplit(".", 1)[-1]
        assert name.strip(), key
        assert desc.strip(), key
        assert name not in {key, last, last.replace("_", " ")}, key
        assert "_" not in name, (key, name)
        assert "\n" not in desc, key
        assert len(desc) <= 140, (key, len(desc))
    for kind in ("features", "prompts", "engine_settings"):
        ids = [e["id"] for e in registry[kind]]
        assert len(ids) == len(set(ids)), kind


def test_stage_parameters_are_named_after_the_stage_labels(
    registry: dict[str, Any], seed: Seed
) -> None:
    for stage in CLIENT_LLM_STAGES:
        label = seed.catalog.stages[stage].label
        entry = _resolve(registry, f"stage_params.{stage}.temperature")
        assert entry is not None
        assert entry["name"].startswith(f"{label}: "), entry
    prompt = next(p for p in registry["prompts"] if p["id"] == "suggest")
    mode = _resolve(registry, "prompt_mode.suggest")
    assert mode is not None
    assert mode["name"].startswith(f"{prompt['name']}: ")


def test_registry_holds_no_prompt_text() -> None:
    text = REGISTRY_FILE.read_text(encoding="utf-8")
    assert "{{" not in text
    assert not re.search(r"\bYou are\b", text)


def test_load_registry_refuses_an_entry_without_a_description(seed: Seed, tmp_path: Path) -> None:
    bad = REGISTRY_FILE.read_text(encoding="utf-8").replace(
        '"description": "Tracks live call stage and intent."', '"description": ""', 1
    )
    assert bad != REGISTRY_FILE.read_text(encoding="utf-8")
    path = tmp_path / "registry.json"
    path.write_text(bad, encoding="utf-8")
    with pytest.raises(ValueError, match="call_state"):
        load_registry(seed, path)


def test_feature_names_are_not_kept_in_a_js_map() -> None:
    for script in OWNER_DIR.glob("*.js"):
        src = script.read_text(encoding="utf-8")
        assert "FEATURE_META" not in src, script.name
        assert "FEATURE_GROUPS" not in src, script.name
        for fid in features.FEATURE_IDS:
            # The old map's shape: `call_state: { name: "Call state", ... }`.
            entry = rf"""(?m)^\s*["']?{fid}["']?\s*:\s*\{{\s*name\s*:"""
            assert not re.search(entry, src), (script.name, fid)


# --- the glossary ---------------------------------------------------------------------------------
class _Glossary(HTMLParser):
    """Element ids and their text, for every element that carries an id."""

    def __init__(self) -> None:
        super().__init__()
        self.text: dict[str, str] = {}
        self._open: list[tuple[str, str | None]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"meta", "link", "br", "img", "input"}:
            return
        ident = dict(attrs).get("id")
        self._open.append((tag, ident))
        if ident:
            self.text.setdefault(ident, "")

    def handle_endtag(self, tag: str) -> None:
        while self._open:
            if self._open.pop()[0] == tag:
                break

    def handle_data(self, data: str) -> None:
        for _tag, ident in self._open:
            if ident:
                self.text[ident] += data


class _CodeLinks(HTMLParser):
    """Codes in the visible text (not in comments, scripts or attributes), the link each sits
    inside, and whether it is in a view subtitle (p.ss-lead), which the console links at load."""

    def __init__(self) -> None:
        super().__init__()
        self.found: list[tuple[str, str | None, bool]] = []
        self._href: list[str | None] = []
        self._skip = 0
        self._lead = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"script", "style"}:
            self._skip += 1
        if tag == "a":
            self._href.append(dict(attrs).get("href"))
        if tag == "p" and "ss-lead" in (dict(attrs).get("class") or "").split():
            self._lead += 1

    def handle_endtag(self, tag: str) -> None:
        if tag in {"script", "style"}:
            self._skip -= 1
        if tag == "a" and self._href:
            self._href.pop()
        if tag == "p" and self._lead:
            self._lead -= 1

    def handle_data(self, data: str) -> None:
        if self._skip:
            return
        href = self._href[-1] if self._href else None
        self.found.extend((code, href, self._lead > 0) for code in CODE.findall(data))


def _glossary_entries(owner: TestClient) -> dict[str, str]:
    r = owner.get(GLOSSARY)
    assert r.status_code == 200
    parser = _Glossary()
    parser.feed(r.text)
    return parser.text


def _js_codes() -> set[str]:
    """Codes in the owner scripts' strings: everything but comments."""
    codes: set[str] = set()
    for script in OWNER_DIR.glob("*.js"):
        src = re.sub(r"/\*.*?\*/", "", script.read_text(encoding="utf-8"), flags=re.S)
        src = re.sub(r"(?m)^\s*//.*$|\s//\s.*$", "", src)
        codes |= set(CODE.findall(src))
    return codes


def test_glossary_page_is_served_with_the_shared_shell(owner: TestClient) -> None:
    r = owner.get(GLOSSARY)
    assert r.status_code == 200
    assert r.headers["content-security-policy"] == OWNER_CSP
    assert r.headers["cache-control"] == "no-store"
    html = r.text
    assert 'id="owner-shell"' in html
    assert 'data-title="Glossary"' in html
    assert html.index('src="/owner/shared.js"') < html.index('src="/owner/shell.js"')
    assert "← Owner console" not in html  # the shell draws the back link


def test_glossary_covers_every_code_the_console_shows(owner: TestClient) -> None:
    entries = _glossary_entries(owner)
    shown = set(NAMED_CODES) | _js_codes()
    for page in OWNER_DIR.glob("*.html"):
        parser = _CodeLinks()
        parser.feed(re.sub(r"<!--.*?-->", "", page.read_text(encoding="utf-8"), flags=re.S))
        shown |= {code for code, _href, _lead in parser.found}
    missing = sorted(c for c in shown if c not in entries)
    assert missing == []
    for code in shown:
        assert code in entries[code], code
        assert len(entries[code].split()) >= 8, (code, entries[code])


def test_every_code_on_a_console_page_links_to_its_entry() -> None:
    """In the page source a code is a glossary link, or it sits in a console view subtitle: the
    console links those when it loads (the subtitle text itself stays as written; SS-401.mjs
    checks the rendered pages, where every code is a link)."""
    leads_linked = 'querySelectorAll(".page-head .ss-lead")'
    assert leads_linked in (OWNER_DIR / "owner.js").read_text(encoding="utf-8")
    for page in OWNER_DIR.glob("*.html"):
        if page.name == "glossary.html":
            continue
        parser = _CodeLinks()
        parser.feed(re.sub(r"<!--.*?-->", "", page.read_text(encoding="utf-8"), flags=re.S))
        for code, href, in_lead in parser.found:
            ok = href == f"{GLOSSARY}#{code}" or (in_lead and page.name == "index.html")
            assert ok, (page.name, code, href)


def test_the_console_header_links_to_the_glossary(owner: TestClient) -> None:
    html = owner.get("/owner").text
    who = html[html.index('<div class="who">') :]
    who = who[: who.index("</div>")]
    assert f'href="{GLOSSARY}"' in who
