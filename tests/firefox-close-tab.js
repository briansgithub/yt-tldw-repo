"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createCloseGuard } = require("../extension-firefox/lib/close-guard.js");
const S = require("../extension-firefox/lib/settings.js");

test("close needs two taps inside the window; a stray or late tap only arms", () => {
  let t = 0;
  const g = createCloseGuard({ windowMs: 2500, now: () => t });
  assert.equal(g.tap(), "arm");
  assert.equal(g.isArmed(), true);
  t = 1000;
  assert.equal(g.tap(), "close");
  assert.equal(g.isArmed(), false, "closing resets the guard");
  t = 2000;
  assert.equal(g.tap(), "arm");
  t = 2000 + 2501;
  assert.equal(g.isArmed(), false, "armed state lapses by itself");
  assert.equal(g.tap(), "arm", "a late second tap re-arms instead of closing");
  g.reset();
  assert.equal(g.isArmed(), false);
});

test("background closes only the sender's own YouTube tab, nothing else", async () => {
  const removed = [];
  let listener;
  const ctx = {
    browser: {
      runtime: { onMessage: { addListener: (fn) => { listener = fn; } }, getManifest: () => ({ version: "0" }), onInstalled: { addListener() {} }, onStartup: { addListener() {} } },
      tabs: { remove: async (id) => removed.push(id), query: async () => [], sendMessage: async () => {} },
      storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
      action: {}, contextMenus: undefined, webRequest: undefined,
    },
    crypto: { subtle: {} }, fetch: async () => ({}), setTimeout, clearTimeout, console, importScripts() {}, self: { YtTldwSettings: S }, navigator: { userAgent: "Firefox/160.0" },
  };
  ctx.globalThis = ctx;
  let src = fs.readFileSync(require.resolve("../extension-firefox/background.js"), "utf8");
  try { vm.runInNewContext(src, ctx); } catch (e) { if (!listener) throw e; /* unrelated startup wiring after the listener */ }
  assert.equal(typeof listener, "function", "message listener registered");
  const send = (msg, sender) => new Promise((resolve) => {
    const keep = listener(msg, sender, resolve);
    if (keep !== true) resolve("no-async");
  });
  assert.equal((await send({ type: "YT_TLDW_CLOSE_TAB" }, { tab: { id: 7 }, url: "https://m.youtube.com/watch?v=x" })).ok, true);
  assert.equal(removed.join(), "7");
  const bad = await send({ type: "YT_TLDW_CLOSE_TAB" }, { tab: { id: 8 }, url: "https://evil.example/" });
  assert.equal(bad.ok, false);
  const noTab = await send({ type: "YT_TLDW_CLOSE_TAB" }, {});
  assert.equal(noTab.ok, false);
  assert.equal(removed.join(), "7", "other tabs untouched");
});
