"""Tests for the Caddy production configuration rendered by deploy/install.sh."""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
from pathlib import Path
from typing import Any

from tests.conftest import REPO_ROOT

INSTALL_SH = REPO_ROOT / "deploy" / "install.sh"
SALESSHIELD_CADDY = REPO_ROOT / "deploy" / "caddy" / "salesshield.caddy"


def _run_cmd(args: list[str], *, env: dict[str, str] | None = None) -> tuple[int, str, str]:
    async def _exec() -> tuple[int, str, str]:
        proc = await asyncio.create_subprocess_exec(
            *args,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=env,
        )
        out, err = await proc.communicate()
        return proc.returncode or 0, out.decode(), err.decode()

    return asyncio.run(_exec())


def _render_caddyfile(domain: str, owner_host: str, port: int) -> str:
    """Render the Caddyfile using deploy/install.sh's rendering function or heredoc."""
    text = INSTALL_SH.read_text(encoding="utf-8")
    func_match = re.search(
        r"(?ms)^render_caddyfile\(\)\s*\{\n.*?\nCADDY\n\}",
        text,
    )
    if func_match is not None:
        snippet = f"{func_match.group(0)}\nrender_caddyfile\n"
    else:
        heredoc_match = re.search(
            r"(?ms)^cat\s+>/etc/caddy/Caddyfile\s+<<CADDY\n(.*?)\nCADDY",
            text,
        )
        assert heredoc_match is not None, "could not find Caddyfile block in deploy/install.sh"
        snippet = f"cat <<CADDY\n{heredoc_match.group(1)}\nCADDY\n"

    bash_bin = shutil.which("bash")
    assert bash_bin is not None, "bash must be available to render Caddyfile"
    code, stdout, stderr = _run_cmd(
        [bash_bin, "-euo", "pipefail", "-c", snippet],
        env={
            "PATH": os.environ.get("PATH", ""),
            "SOTTO_DOMAIN": domain,
            "SOTTO_OWNER_ORIGIN": f"https://{owner_host}",
            "PORT": str(port),
        },
    )
    assert code == 0, f"failed to render Caddyfile: {stderr}"
    return stdout


def _strip_comments(text: str) -> str:
    lines: list[str] = []
    for line in text.splitlines():
        if line.lstrip().startswith("#"):
            continue
        lines.append(line)
    return "\n".join(lines)


def _extract_block(text: str, header_prefix: str) -> str:
    """Extract the brace-balanced block whose opening line matches header_prefix."""
    lines = text.splitlines()
    start_idx: int | None = None
    for idx, line in enumerate(lines):
        stripped = line.strip()
        if stripped.startswith(header_prefix) and stripped.endswith("{"):
            start_idx = idx
            break
    assert start_idx is not None, f"missing block starting with {header_prefix!r}"

    depth = 0
    collected: list[str] = []
    for line in lines[start_idx:]:
        collected.append(line)
        in_quote = False
        for ch in line:
            if ch == '"':
                in_quote = not in_quote
            elif not in_quote:
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
        if depth == 0:
            return "\n".join(collected)
    raise AssertionError(f"unclosed block starting with {header_prefix!r}")


def _split_site_handles(site_block: str) -> tuple[str, dict[str, str]]:
    """Split a site block into (top_level_outside_handles, {handle_label: handle_block})."""
    inner = site_block.split("{", 1)[1].rsplit("}", 1)[0]
    lines = inner.splitlines()
    top: list[str] = []
    handles: dict[str, str] = {}
    i = 0
    while i < len(lines):
        stripped = lines[i].strip()
        if stripped == "handle {" or stripped.startswith("handle "):
            assert stripped.endswith("{"), f"expected braced handle block, got: {stripped}"
            label = stripped[len("handle") : -1].strip()
            block = _extract_block("\n".join(lines[i:]), stripped[:-1].strip())
            handles[label] = block
            i += len(block.splitlines())
            continue
        top.append(lines[i])
        i += 1
    return "\n".join(top), handles


def _reverse_proxy_blocks(text: str) -> list[str]:
    """Return every reverse_proxy directive (single-line or braced block) in text."""
    clean = _strip_comments(text)
    lines = clean.splitlines()
    found: list[str] = []
    i = 0
    while i < len(lines):
        stripped = lines[i].strip()
        if stripped.startswith("reverse_proxy "):
            if stripped.endswith("{"):
                block = _extract_block("\n".join(lines[i:]), "reverse_proxy ")
                found.append(block)
                i += len(block.splitlines())
                continue
            found.append(stripped)
        i += 1
    return found


def _assert_no_browse(text: str) -> None:
    clean = _strip_comments(text)
    assert re.search(r"\bbrowse\b", clean) is None, "directory browsing must be disabled"


def _assert_proxy_has_real_ip(block: str, target: str) -> None:
    proxies = _reverse_proxy_blocks(block)
    assert len(proxies) == 1, f"expected 1 reverse_proxy in block, got: {proxies}"
    proxy = proxies[0]
    assert f"reverse_proxy {target}" in proxy
    assert "header_up X-Real-IP {remote_host}" in proxy


def test_rendered_caddyfile_routes_limits_headers_and_validation(tmp_path: Path) -> None:
    domain = "app.example.test"
    owner_host = "owner.example.test"
    port = 8788
    target = f"127.0.0.1:{port}"

    rendered = _render_caddyfile(domain, owner_host, port)

    assert "$SOTTO_DOMAIN" not in rendered
    assert "SOTTO_OWNER_ORIGIN" not in rendered
    assert "$PORT" not in rendered
    assert "import /etc/caddy/sites/*.caddy" in rendered
    _assert_no_browse(rendered)

    proxies = _reverse_proxy_blocks(rendered)
    assert len(proxies) >= 8
    for proxy in proxies:
        assert "header_up X-Real-IP {remote_host}" in proxy

    # App host block
    app_block = _extract_block(rendered, f"{domain} ")
    app_top, app_handles = _split_site_handles(app_block)
    assert "request_body" not in app_top, "app host must not apply server-wide request_body cap"
    assert "header /reset-password* Referrer-Policy no-referrer" in app_top

    assert "/downloads/*" in app_handles
    downloads = app_handles["/downloads/*"]
    assert "root * /var/www" in downloads
    assert "header Content-Disposition attachment" in downloads
    assert "file_server" in downloads
    _assert_no_browse(downloads)

    expected_limits = {
        "/api/v1/recordings/*": "125MB",
        "/api/v1/issue-attachments": "6MB",
        "/api/v1/company/email/attachments*": "6MB",
        "/api/v1/company/dna*": "128KB",
        "/api/v1/llm/stream": "256KB",
        "": "64KB",
    }
    for route, limit in expected_limits.items():
        assert route in app_handles, f"missing handle for {route!r}"
        hblock = app_handles[route]
        assert f"max_size {limit}" in hblock
        _assert_proxy_has_real_ip(hblock, target)

    assert "flush_interval -1" in app_handles["/api/v1/llm/stream"]

    # Owner host block
    owner_block = _extract_block(rendered, f"{owner_host} ")
    owner_top, owner_handles = _split_site_handles(owner_block)
    assert "request_body" not in owner_top, "owner host must not apply server-wide request_body cap"
    assert "redir / /owner 302" in owner_top
    assert (
        "@app not path /owner /owner/* /api/owner/* /assets/fonts/* /api/owner/issue-attachments"
        in owner_top
    )

    assert "@app" in owner_handles
    assert "respond 404" in owner_handles["@app"]
    assert "/api/owner/issue-attachments" in owner_handles
    assert "max_size 6MB" in owner_handles["/api/owner/issue-attachments"]
    _assert_proxy_has_real_ip(owner_handles["/api/owner/issue-attachments"], target)
    assert "" in owner_handles
    assert "max_size 64KB" in owner_handles[""]
    _assert_proxy_has_real_ip(owner_handles[""], target)

    caddy_bin = shutil.which("caddy")
    if caddy_bin is not None:
        sites_dir = tmp_path / "sites"
        sites_dir.mkdir()
        (sites_dir / "salesshield.caddy").write_text(
            SALESSHIELD_CADDY.read_text(encoding="utf-8"),
            encoding="utf-8",
        )
        cfg_file = tmp_path / "Caddyfile"
        cfg_file.write_text(
            rendered.replace("/etc/caddy/sites/*.caddy", str(sites_dir / "*.caddy")),
            encoding="utf-8",
        )
        code, _, stderr = _run_cmd(
            [caddy_bin, "validate", "--config", str(cfg_file), "--adapter", "caddyfile"]
        )
        assert code == 0, f"caddy validate failed: {stderr}"

        adapt_code, adapt_out, adapt_err = _run_cmd(
            [caddy_bin, "adapt", "--config", str(cfg_file), "--adapter", "caddyfile"]
        )
        assert adapt_code == 0, f"caddy adapt failed: {adapt_err}"
        adapted: dict[str, Any] = json.loads(adapt_out)
        _assert_adapted_routes(adapted, domain, owner_host)


def _extract_route_limits(routes: list[dict[str, Any]]) -> tuple[dict[str, int], int | None]:
    max_sizes: dict[str, int] = {}
    llm_flush: int | None = None
    for route in routes:
        paths = route.get("match", [{}])[0].get("path", ["<default>"])
        sub = route["handle"][0].get("routes", [])
        for step in sub:
            for handler in step.get("handle", []):
                if handler.get("handler") == "request_body":
                    max_sizes[paths[0]] = handler["max_size"]
                if paths[0] == "/api/v1/llm/stream" and handler.get("handler") == "reverse_proxy":
                    llm_flush = handler.get("flush_interval")
    return max_sizes, llm_flush


def _assert_adapted_routes(adapted: dict[str, Any], domain: str, owner_host: str) -> None:
    servers: dict[str, Any] = adapted["apps"]["http"]["servers"]
    routes_by_host: dict[str, list[dict[str, Any]]] = {}
    for server in servers.values():
        for route in server["routes"]:
            hosts = route.get("match", [{}])[0].get("host", [])
            for host in hosts:
                routes_by_host[host] = route["handle"][0]["routes"]

    owner_routes = routes_by_host[owner_host]
    not_idx = next(
        idx for idx, r in enumerate(owner_routes) if r.get("match") and "not" in r["match"][0]
    )
    fallback_idx = next(
        idx
        for idx, r in enumerate(owner_routes)
        if "match" not in r and r.get("handle", [{}])[0].get("handler") == "subroute"
    )
    assert not_idx < fallback_idx, "owner 404 gate must run before fallback reverse_proxy"

    owner_sizes, _ = _extract_route_limits(owner_routes)
    assert owner_sizes["/api/owner/issue-attachments"] == 6_000_000
    assert owner_sizes["<default>"] == 64_000

    app_sizes, llm_flush = _extract_route_limits(routes_by_host[domain])
    assert app_sizes["/api/v1/recordings/*"] == 125_000_000
    assert app_sizes["/api/v1/issue-attachments"] == 6_000_000
    assert app_sizes["/api/v1/company/email/attachments*"] == 6_000_000
    assert app_sizes["/api/v1/company/dna*"] == 128_000
    assert app_sizes["/api/v1/llm/stream"] == 256_000
    assert app_sizes["<default>"] == 64_000
    assert llm_flush == -1


def test_salesshield_caddy_aligned_and_hardened() -> None:
    content = SALESSHIELD_CADDY.read_text(encoding="utf-8")
    _assert_no_browse(content)

    site_block = _extract_block(content, "salesshield.agncompu.com ")
    _, handles = _split_site_handles(site_block)
    assert "/downloads/*" in handles
    downloads = handles["/downloads/*"]
    assert "root * /var/www" in downloads
    assert "header Content-Disposition attachment" in downloads
    assert "file_server" in downloads

    rendered = _render_caddyfile("app.example.test", "owner.example.test", 8788)
    _, app_handles = _split_site_handles(_extract_block(rendered, "app.example.test "))
    assert app_handles["/downloads/*"] == downloads

    proxies = _reverse_proxy_blocks(content)
    assert proxies, "salesshield.caddy must have at least one reverse_proxy block"
    for proxy in proxies:
        assert "header_up X-Real-IP {remote_host}" in proxy
