// Exercise the real page runner and worker with no site access or browser profile.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

async function simulate({ adapter, opts = {}, stop = false, fetch }) {
  const node = () => ({
    style: {}, dataset: {}, append(first) { this.firstElementChild = first; },
    querySelector: node, addEventListener() {}, remove() {},
  });
  const window = new EventTarget();
  window.__gbcKrogerCtx = { "x-laf-object": "test" };
  const context = vm.createContext({
    window, document: { body: node(), documentElement: node(), createElement: node, getElementById: () => null },
    CustomEvent, MutationObserver: class { observe() {} }, setTimeout() {},
    location: { hostname: "www.kroger.com", pathname: "/" }, fetch, console, Headers, URLSearchParams,
  });
  vm.runInContext(source("content/runner.js"), context);
  if (typeof adapter === "string") vm.runInContext(source("content/" + adapter + ".js"), context);
  else window.__gbc.register({ id: "test", isCouponPage: () => false, run: adapter });
  const send = (type, data) => window.dispatchEvent(new CustomEvent("gbc:" + type, { detail: JSON.stringify(data) }));
  window.addEventListener("gbc:sleep", e => stop ? send("stop") : send("wake", JSON.parse(e.detail).id));
  return new Promise(resolve => {
    window.addEventListener("gbc:done", e => resolve(JSON.parse(e.detail)));
    send("run", { opts });
  });
}

test("discount excludes spend threshold and failed clips don't count", async () => {
  const r = await simulate({ adapter: async ctx => {
    const cards = ["$2 off when you spend $30", "$5 off one", "Spend $50"];
    const ranked = ctx.biggestFirst(cards, ctx.dollarsOff);
    ctx.found(3, 0);
    for (const [i, card] of ranked.entries()) await ctx.clip(() => i === 0, [1, 1], ctx.dollarsOff(card));
  } });
  assert.equal(r.status, "partial");
  assert.equal(r.failed, 2);
  assert.equal(r.savings, 5);
});

test("stop during a pause cancels the pending click", async () => {
  let clicks = 0;
  const r = await simulate({ stop: true, adapter: ctx => ctx.clip(() => ++clicks) });
  assert.equal(r.status, "stopped");
  assert.equal(clicks, 0);
});

async function kroger(coupons, opts, replies = []) {
  const ids = [];
  const r = await simulate({ adapter: "kroger", opts, fetch: async (_, init) => {
    if (!init.body) return Response.json({ data: { coupons } });
    const { action, couponId } = JSON.parse(init.body);
    assert.equal(action, "CLIP");
    ids.push(couponId);
    return replies.shift() || new Response();
  } });
  return { ids, r };
}

test("Kroger capacity, rate limit and next scheduled pass", async () => {
  const coupons = [1, 2, 3].map(id => ({ id, savings: id }));
  const full = await kroger(coupons, {}, [new Response(), new Response("TooManyCouponsOnCard", { status: 422 })]);
  assert.equal(full.r.status, "full");
  assert.equal(full.r.remaining, 2);
  assert.deepEqual(full.ids, ["3", "2"]);
  coupons[2].addedToCard = true;
  const blocked = await kroger(coupons, {}, [new Response(null, { status: 429 })]);
  assert.equal(blocked.r.status, "blocked");
  assert.deepEqual(blocked.ids, ["2"]);
  assert.deepEqual((await kroger(coupons)).ids, ["2", "1"]);
});

test("one stopped or broken store leaves other stores and summary intact", async () => {
  const calls = [], badges = [], notices = [];
  const event = { addListener() {} };
  const sandbox = vm.createContext({
    chrome: {
      runtime: { onInstalled: event, onStartup: event, onMessage: event },
      tabs: { onRemoved: event }, alarms: { onAlarm: event },
      notifications: { onClicked: event, create: (_, n) => notices.push(n.message) },
      action: { setBadgeBackgroundColor() {}, setBadgeText: b => badges.push(b.text) },
      storage: { local: { get: async () => ({}), set: async () => {} } },
    },
    STORES: [], sortStores: () => [], runnable: () => true, liveMap: () => ({}),
    storeById: id => ({ id, name: id, adapter: id === "other" ? "other" : "same" }),
    console: { error() {} }, setInterval, clearInterval, plural: n => String(n),
    mockRun: async store => {
      calls.push(store.id);
      if (store.id === "broken") throw Error("tab closed");
      return { status: "partial", failed: 2, clipped: 1 };
    },
  });
  vm.runInContext(source("background.js").replace(/^import .*$/gm, "") + "\nrunStore = mockRun;", sandbox);
  await vm.runInContext('enqueue(["skip","broken","next","other"], true); stopRuns("skip"); queue', sandbox);
  assert.deepEqual(calls.sort(), ["broken", "next", "other"]);
  assert.deepEqual(badges, ["!"]);
  assert.match(notices[0], /broken \(error\).*next \(2 failed\)/);
});
