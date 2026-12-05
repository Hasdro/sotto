// SEC-09: pure helpers for safe app:// URL decoding and IPC sender/frame validation,
// extracted from main.cjs so Node tests run without Electron.

/** Decode a URL pathname, returning null instead of throwing on malformed percent-encoding. */
function safeDecodePathname(pathname) {
  if (typeof pathname !== "string") return null;
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

/** Return true only when event comes from mainWin or miniWin with a frame under origin. */
function isOwnAppSender(event, { mainWin, miniWin, origin } = {}) {
  const sender = event?.sender;
  if (!sender) return false;
  if (sender !== mainWin?.webContents && sender !== miniWin?.webContents) return false;
  if (typeof origin !== "string" || !origin) return false;
  const url = event?.senderFrame?.url ?? "";
  return typeof url === "string" && url.startsWith(`${origin}/`);
}

module.exports = { safeDecodePathname, isOwnAppSender };
