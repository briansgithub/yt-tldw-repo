"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const S = require("../extension-firefox/lib/settings.js");

// Minimal DOM: just enough tree behaviour for the panel mount logic.
class Node {
  constructor(tag, id = "") {
    this.tag = tag;
    this.id = id;
    this.children = [];
    this.parentElement = null;
    this.rendered = true;
    const set = new Set();
    this.classList = { add: (c) => set.add(c), remove: (c) => set.delete(c), has: (c) => set.has(c), toggle() {} };
  }
  get firstChild() { return this.children[0] || null; }
  appendChild(el) { return this.insertBefore(el, null); }
  insertBefore(el, ref) {
    el.parentElement?.removeChild(el);
    const at = ref ? this.children.indexOf(ref) : this.children.length;
    this.children.splice(at, 0, el);
    el.parentElement = this;
    return el;
  }
  removeChild(el) {
    this.children.splice(this.children.indexOf(el), 1);
    el.parentElement = null;
  }
  contains(el) { return el === this || this.children.some((c) => c.contains(el)); }
  getClientRects() { return this.rendered ? [{}] : []; }
}

function fixture(hostname) {
  const root = new Node("html");
  const hosts = { desktop: [], mobile: [] };
  const timers = [];
  const panel = new Node("div", "yt-tldw-moments");
  const ctx = {
    self: { YtTldwSettings: S }, location: { hostname },
    browser: {
      runtime: { onMessage: { addListener() {} }, sendMessage: async () => {} },
      storage: { local: { set: async () => {} }, onChanged: { addListener() {} } },
    },
    YtTldwQueuePlayback: { isActive: () => false, hold: () => false, ready() {}, prepare() {} },
    window: { addEventListener() {} },
    document: {
      documentElement: root,
      getElementById: (id) => (id === "yt-tldw-moments" ? panel : null),
      querySelectorAll: (sel) => (sel.includes("ytd-watch-flexy #below") ? hosts.desktop
        : sel.includes("watch-below-the-player") || sel.includes("ytm-watch #below") ? hosts.mobile : []),
    },
    setTimeout: (fn) => timers.push(fn),
    clearTimeout() {}, performance: { now: () => 0 },
  };
  let source = fs.readFileSync(require.resolve("../extension-firefox/content.js"), "utf8");
  source = source.replace("  init();", `
    watchPartyPanel = () => null;
    globalThis.harness = { mount: mountMomentsPanelHost, schedule: scheduleMomentsMount };
  `);
  vm.runInNewContext(source, ctx);
  const flush = () => timers.splice(0).forEach((fn) => fn());
  return { h: ctx.harness, root, hosts, panel, flush };
}

for (const [name, hostname, key] of [["desktop", "www.youtube.com", "desktop"], ["mobile", "m.youtube.com", "mobile"]]) {
  test(`${name}: panel is parked, never floated, until the below-player host exists, then moves in`, () => {
    const f = fixture(hostname);
    f.h.mount(f.panel);
    assert.ok(f.panel.classList.has("yt-tldw-panel-parked"), "hidden while there is no host");
    assert.ok(!f.panel.classList.has("yt-tldw-panel-overlay"), "no overlay over the player");
    assert.equal(f.panel.parentElement, f.root);
    const host = new Node("div", "below");
    const existing = new Node("div", "existing");
    host.appendChild(existing);
    f.hosts[key].push(host);
    f.h.schedule();
    f.h.schedule(); // throttled: one pending timer
    f.flush();
    assert.equal(f.panel.parentElement, host);
    assert.equal(host.firstChild, f.panel, "sits first, right under the player");
    assert.ok(!f.panel.classList.has("yt-tldw-panel-parked"));
    assert.ok(f.panel.classList.has("yt-tldw-panel-inline"));
  });

  test(`${name}: panel follows a rebuilt host and stays put when the host is merely hidden`, () => {
    const f = fixture(hostname);
    const first = new Node("div", "below");
    f.hosts[key].push(first);
    f.h.mount(f.panel);
    assert.equal(f.panel.parentElement, first);
    first.rendered = false; // fullscreen / theater hides it: keep the panel where it is
    f.h.mount(f.panel);
    assert.equal(f.panel.parentElement, first);
    const second = new Node("div", "below");
    f.hosts[key][0] = second; // SPA navigation rebuilt the container
    f.h.schedule();
    f.flush();
    assert.equal(f.panel.parentElement, second);
    assert.equal(first.children.length, 0);
    f.h.mount(f.panel);
    assert.deepEqual(second.children, [f.panel], "idempotent: no duplicate mounts");
  });
}
