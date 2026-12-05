// SEC-09: safe app:// URL decoding and IPC sender/frame guards for desktop windows.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { safeDecodePathname, isOwnAppSender } = require("../ipc-guard.cjs");

const ORIGIN = "app://sotto";

test("safeDecodePathname returns null for malformed percent-encoding without throwing", () => {
  assert.equal(safeDecodePathname("/%ZZ"), null);
  assert.equal(safeDecodePathname(new URL("app://sotto/%ZZ").pathname), null);
  assert.equal(safeDecodePathname("/%E0%A4%A"), null);
  assert.equal(safeDecodePathname("/assets/file%2"), null);
  assert.equal(safeDecodePathname(null), null);
  assert.equal(safeDecodePathname(undefined), null);
});

test("safeDecodePathname decodes valid pathnames", () => {
  assert.equal(safeDecodePathname("/"), "/");
  assert.equal(safeDecodePathname("/index.html"), "/index.html");
  assert.equal(safeDecodePathname("/hello%20world.js"), "/hello world.js");
});

test("isOwnAppSender accepts main and mini webContents with a frame URL under the app origin", () => {
  const mainWc = { id: 1 };
  const miniWc = { id: 2 };
  const wins = {
    mainWin: { webContents: mainWc },
    miniWin: { webContents: miniWc },
    origin: ORIGIN,
  };

  assert.equal(isOwnAppSender({ sender: mainWc, senderFrame: { url: `${ORIGIN}/` } }, wins), true);
  assert.equal(
    isOwnAppSender({ sender: mainWc, senderFrame: { url: `${ORIGIN}/call` } }, wins),
    true,
  );
  assert.equal(
    isOwnAppSender({ sender: miniWc, senderFrame: { url: `${ORIGIN}/mini` } }, wins),
    true,
  );
});

test("isOwnAppSender rejects any other sender or non-app frame URL", () => {
  const mainWc = { id: 1 };
  const miniWc = { id: 2 };
  const foreignWc = { id: 3 };
  const wins = {
    mainWin: { webContents: mainWc },
    miniWin: { webContents: miniWc },
    origin: ORIGIN,
  };

  // Spoofed/other webContents even if frame URL looks like the app origin
  assert.equal(
    isOwnAppSender({ sender: foreignWc, senderFrame: { url: `${ORIGIN}/` } }, wins),
    false,
  );
  // Missing sender when windows are closed must not match undefined === undefined
  assert.equal(
    isOwnAppSender(
      { senderFrame: { url: `${ORIGIN}/` } },
      { mainWin: null, miniWin: null, origin: ORIGIN },
    ),
    false,
  );
  assert.equal(isOwnAppSender(null, wins), false);
  // Valid sender webContents with non-app, lookalike, or missing frame URL
  for (const badFrame of [
    { url: "https://evil.example/" },
    { url: "app://sotto.evil/" },
    { url: ORIGIN },
    { url: "" },
    { url: 123 },
    {},
    null,
    undefined,
  ]) {
    assert.equal(
      isOwnAppSender({ sender: mainWc, senderFrame: badFrame }, wins),
      false,
      JSON.stringify(badFrame),
    );
    assert.equal(
      isOwnAppSender({ sender: miniWc, senderFrame: badFrame }, wins),
      false,
      JSON.stringify(badFrame),
    );
  }
  assert.equal(
    isOwnAppSender(
      { sender: mainWc, senderFrame: { url: `${ORIGIN}/` } },
      { mainWin: null, miniWin: null, origin: ORIGIN },
    ),
    false,
  );
  assert.equal(
    isOwnAppSender({ sender: mainWc, senderFrame: { url: `${ORIGIN}/` } }, { ...wins, origin: "" }),
    false,
  );
});

test("main.cjs wires ipc-guard helpers into serve, mini-last, mini-show, and call-state", () => {
  const main = fs.readFileSync(path.join(__dirname, "..", "main.cjs"), "utf8");
  assert.match(main, /require\(["']\.\/ipc-guard\.cjs["']\)/);

  const serveBlock = main.slice(
    main.indexOf("async function serve(request)"),
    main.indexOf("function openExternal(url)"),
  );
  assert.match(serveBlock, /safeDecodePathname\(pathname\)/);
  assert.match(
    serveBlock,
    /if \(decoded === null\) return new Response\("not found", \{ status: 404 \}\);/,
  );
  assert.equal(serveBlock.includes("decodeURIComponent"), false);

  assert.match(
    main,
    /ipcMain\.handle\("mini-last", \(event\) => \{\s*if \(!isOwnAppSender\(event\)\) return null;/,
  );
  assert.match(
    main,
    /ipcMain\.on\("mini-show", \(event, show\) => \{\s*if \(!isOwnAppSender\(event\)\) return;/,
  );
  assert.match(
    main,
    /ipcMain\.handle\("call-state", \(event\) => \{\s*if \(!isOwnAppSender\(event\)\) return \{ app: null \};/,
  );

  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  assert.ok(pkg.build.files.includes("ipc-guard.cjs"));
});
