/**
 * Desktop crash safety, redacted disk logging (L5: critical errors only, <= 5 MB / 7 days),
 * and renderer auto-reload with active-call state restore (S2).
 */
const fs = require("node:fs");
const path = require("node:path");

const MAX_LOG_BYTES = 5 * 1024 * 1024; // 5 MB (L5)
const MAX_LOG_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days (L5)

// Canonical redaction spec (RED-02): generated copy of packages/shared/schema/redaction.json.
const spec = require("./redaction.json");

const BLOCKED_KEYS = new Set(spec.blocked_keys);
const BLOCKED_SUBSTRINGS = spec.blocked_substrings;
const LOG_RULES = spec.profiles.log.order.map((name) => {
  const pat = spec.patterns[name];
  return {
    re: new RegExp(pat.source, `g${pat.flags}`),
    replacement: spec.profiles.log.replacements[name] ?? pat.replacement,
  };
});

function isBlockedKey(key) {
  const low = String(key || "")
    .toLowerCase()
    .trim();
  if (BLOCKED_KEYS.has(low)) return true;
  return BLOCKED_SUBSTRINGS.some((sub) => low.includes(sub));
}

function redactString(value) {
  let out = String(value);
  for (const { re, replacement } of LOG_RULES) out = out.replace(re, replacement);
  return out.slice(0, 1024);
}

function redactRecord(obj) {
  if (!obj || typeof obj !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (isBlockedKey(k)) continue;
    if (typeof v === "string") out[k] = redactString(v);
    else if (typeof v === "number" || typeof v === "boolean") out[k] = v;
  }
  return out;
}

/**
 * Redacted critical-error disk logger stored in `<userData>/logs/safety.log` (L5).
 * Enforces <= 5 MB total size and <= 7 days retention on write and prune.
 */
function createDiskLogger({
  userDataDir,
  now = () => Date.now(),
  maxBytes = MAX_LOG_BYTES,
  maxAgeMs = MAX_LOG_AGE_MS,
}) {
  const dir = path.join(userDataDir, "logs");
  const file = path.join(dir, "safety.log");

  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true });
  }

  function prune() {
    if (!fs.existsSync(file)) return;
    const cutoff = now() - maxAgeMs;
    const raw = fs.readFileSync(file, "utf8");
    const lines = raw.split("\n").filter(Boolean);
    const kept = [];
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (typeof parsed.tsMs === "number" && parsed.tsMs >= cutoff) kept.push(line);
      } catch {
        // drop malformed line
      }
    }
    let joined = kept.join("\n") + (kept.length ? "\n" : "");
    while (Buffer.byteLength(joined, "utf8") > maxBytes && kept.length > 1) {
      kept.shift();
      joined = `${kept.join("\n")}\n`;
    }
    fs.writeFileSync(file, joined, { encoding: "utf8", mode: 0o600 });
  }

  function writeCritical(stage, event, details = {}) {
    try {
      ensureDir();
      const entry = {
        tsMs: now(),
        level: "error",
        stage: redactString(stage),
        event: redactString(event),
        meta: redactRecord(details),
      };
      fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
      const stat = fs.statSync(file);
      if (stat.size > maxBytes) prune();
    } catch {
      // Never crash the app because disk logging failed.
    }
  }

  function readRecent(maxLines = 100) {
    try {
      prune();
      if (!fs.existsSync(file)) return "";
      const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
      return lines.slice(-maxLines).join("\n");
    } catch {
      return "";
    }
  }

  return { file, writeCritical, prune, readRecent };
}

/** Attach Node process crash handlers (uncaughtException, unhandledRejection). */
function installProcessHandlers({ proc = process, logger }) {
  const onUncaught = (err) => {
    logger.writeCritical("electron.main", "uncaughtException", {
      error_name: err?.name || "Error",
      message: err?.message || String(err),
      stack: err?.stack ? String(err.stack).split("\n").slice(0, 6).join(" | ") : "",
    });
  };
  const onRejection = (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    logger.writeCritical("electron.main", "unhandledRejection", {
      error_name: err.name || "Error",
      message: err.message,
    });
  };
  proc.on("uncaughtException", onUncaught);
  proc.on("unhandledRejection", onRejection);
  return () => {
    proc.removeListener("uncaughtException", onUncaught);
    proc.removeListener("unhandledRejection", onRejection);
  };
}

/**
 * Attach renderer crash & load-failure recovery to a BrowserWindow:
 * reloads the window automatically and preserves recovery state (e.g. active callId/route).
 */
function attachWindowSafety({
  win,
  origin,
  logger,
  getRecoveryState = () => null,
  reloadDelayMs = 250,
  maxReloadsPerMin = 5,
  now = () => Date.now(),
}) {
  const reloadTimes = [];

  function scheduleReload(reason) {
    const t = now();
    while (reloadTimes.length && t - reloadTimes[0] > 60_000) reloadTimes.shift();
    if (reloadTimes.length >= maxReloadsPerMin) {
      logger.writeCritical("electron.renderer", "reload_loop_stopped", { reason });
      return false;
    }
    reloadTimes.push(t);
    const saved = getRecoveryState();
    const target =
      saved?.route && typeof saved.route === "string" && saved.route.startsWith("/")
        ? `${origin}${saved.route}`
        : `${origin}/`;
    setTimeout(() => {
      if (!win.isDestroyed()) void win.loadURL(target);
    }, reloadDelayMs);
    return true;
  }

  win.webContents.on("render-process-gone", (_event, details) => {
    logger.writeCritical("electron.renderer", "render-process-gone", {
      reason: details?.reason || "unknown",
      exitCode: Number(details?.exitCode ?? -1),
    });
    if (details?.reason !== "clean-exit") scheduleReload(details?.reason || "crashed");
  });

  win.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (isMainFrame === false || errorCode === -3) return; // ignore subframe or aborted loads
      logger.writeCritical("electron.renderer", "did-fail-load", {
        errorCode: Number(errorCode),
        errorDescription: String(errorDescription || ""),
        url: String(validatedURL || "").split(/[?#]/)[0],
      });
      scheduleReload(`did-fail-load:${errorCode}`);
    },
  );

  return { scheduleReload };
}

/** Register IPC channels for renderer critical logging, diagnostics export, and recovery state. */
function registerSafetyIpc({ ipcMain, logger, origin, isMainSender = () => true }) {
  let recoveryState = null;
  const fromOwn = (event) => {
    const url = event?.senderFrame?.url ?? event?.sender?.getURL?.() ?? "";
    return typeof url === "string" && url.startsWith(`${origin}/`);
  };

  ipcMain.handle("obs:log-critical", (event, entry) => {
    if (!fromOwn(event)) return false;
    logger.writeCritical(
      String(entry?.stage || "renderer"),
      String(entry?.event || "error"),
      entry?.meta && typeof entry.meta === "object" ? entry.meta : {},
    );
    return true;
  });

  ipcMain.handle("obs:read-diagnostics", (event) => {
    if (!fromOwn(event)) return "";
    return logger.readRecent(100);
  });

  ipcMain.handle("call:save-recovery", (event, state) => {
    if (!fromOwn(event)) return false;
    recoveryState = state && typeof state === "object" ? { ...state, savedAt: Date.now() } : null;
    return true;
  });

  // UX2-02: only the main window may restore a route; the mini window would turn into a
  // second full app on /call and leave the main window without its recovery state.
  ipcMain.handle("call:take-recovery", (event) => {
    if (!fromOwn(event) || !isMainSender(event)) return null;
    const out = recoveryState;
    recoveryState = null;
    return out;
  });

  return {
    getRecoveryState: () => recoveryState,
  };
}

module.exports = {
  MAX_LOG_BYTES,
  MAX_LOG_AGE_MS,
  redactString,
  redactRecord,
  createDiskLogger,
  installProcessHandlers,
  attachWindowSafety,
  registerSafetyIpc,
};
