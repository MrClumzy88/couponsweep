// Exercise the real page runner and worker with no site access or browser profile.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { expiryMessage } from "../util.js";
import { digitalMatches, receiptInsights, priorityOrder, matchCouponsCom, buildStacks } from "../matcher.js";
import vm from "node:vm";
import { test } from "node:test";

const source = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

async function simulate({ adapter, opts = {}, stop = false, fetch }) {
  const node = () => ({
    style: {}, dataset: {}, append(first) { this.firstElementChild = first; },
    querySelector: node, addEventListener() {}, remove() {},
  });
  const window = new EventTarget();
  window.AB = { userInfo: { SWY_SHOP_TOKEN: "fixture", branchId: 1, UUID: "demo" } };
  window.__gbcKrogerCtx = { "x-laf-object": "test" };
  const context = vm.createContext({
    window, document: { cookie: "fiatsCookie=DSI_1; visitorId=fixture", body: node(), documentElement: node(), createElement: node, getElementById: () => null },
    CustomEvent, MutationObserver: class { observe() {} }, setTimeout() {},
    location: { hostname: adapter === "albertsons" ? "www.albertsons.com" : "www.kroger.com", pathname: "/" }, fetch, console, Headers, URLSearchParams,
  });
  vm.runInContext(source("content/runner.js"), context);
  if (typeof adapter === "string") vm.runInContext(source("content/" + adapter + ".js"), context);
  else window.__gbc.register({ id: "test", isCouponPage: () => false, run: adapter });
  const send = (type, data) => window.dispatchEvent(new CustomEvent("gbc:" + type, { detail: JSON.stringify(data) }));
  if (opts.rank) window.addEventListener("gbc:rank", e => send("order", opts.rank(JSON.parse(e.detail))));
  window.addEventListener("gbc:sleep", e => stop ? send("stop") : send("wake", JSON.parse(e.detail).id));
  return new Promise(resolve => {
    window.addEventListener("gbc:done", e => resolve(JSON.parse(e.detail)));
    send("run", { opts });
  });
}

test("discount excludes spend threshold and failed clips don't count", async () => {
  const r = await simulate({ adapter: async ctx => {
    assert.equal(ctx.dollarsOff("Save 75¢ when you spend $25"), 0.75);
    assert.equal(ctx.dollarsOff("50¢ off"), 0.50);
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

test("only repeat trips raise product priority, and no coupon is excluded", async () => {
  const now = Date.now();
  const items = [{ name: "Acme Oat Milk" }, { name: "Acme Oat Milk" }];
  const trip = { id: "first", at: new Date(now).toISOString(), items };
  const old = { ...trip, id: "old", at: new Date(now - 130 * 864e5).toISOString() };
  const recent = { ...trip, id: "second" };
  const labels = ["Shampoo", "Acme Milk", "4x Fuel Points", "$5 off a $50 purchase", "Free apples"];
  const prefs = { fuel: true, basket: true, usual: true };
  assert.deepEqual(priorityOrder(labels, prefs, [trip, old], true), [2, 3, 4, 0, 1]);
  assert.deepEqual(priorityOrder(labels, prefs, [trip, recent], false), [3, 4, 1, 0, 2]);
  const coupons = labels.map((description, i) => ({ id: i, description, savings: [10, 2, 0, 5, 0][i] }));
  const rank = texts => priorityOrder(texts, prefs, [trip, recent], true);
  assert.deepEqual((await kroger(coupons, { smart: true, rank })).ids, ["3", "2", "4", "1", "0"]);
  for (const opts of [{}, { smart: true }, { smart: true, rank: () => [0, 0, 0, 0, 0] }]) {
    assert.deepEqual((await kroger(coupons, opts)).ids, ["0", "3", "1", "2", "4"]);
  }
});

test("simple spending bonuses rank ahead of single-product offers", () => {
  assert.deepEqual(priorityOrder([
    "Spend $20 on shampoo", "Spend $50, get $5 back", "Save $3 when you spend $30",
    "Save $1 on cheese", "Buy one get one free",
  ], { basket: true }, [], false), [1, 2, 0, 3, 4]);
});

test("similar UPCs stay separate and overlapping offers are alternatives", () => {
  const items = ["12345671", "12345672"].map(upc => ({ name: "Milk", upc }));
  const matches = matchCouponsCom([{ upcs: ["0012345671"], cents: 200 }], items);
  assert.deepEqual(matches[0].upcs, ["12345671"]);
  const stacks = buildStacks(items, { printable: matches, rebate: matches });
  assert.equal(stacks.length, 1);
  assert.equal(stacks[0].best, 2);
  assert.equal(stacks[0].total, undefined);
});

test("receipt prices compare quantities and ignore missing and legacy zero amounts", () => {
  const now = new Date(2026, 5, 20).getTime();
  const item = { name: "Soap", upc: "12345678", qty: 2, regular: 10, price: 6 };
  const receipts = [[item, item], [{ ...item, qty: 1, price: 2, regular: 3 }],
    [{ ...item, price: null }], [{ ...item, price: 0, regular: undefined }]]
    .map((items, id) => ({ id, items, at: new Date(now - id * 864e5).toISOString() }));
  const report = receiptInsights(receipts, now);
  assert.equal(report.centsOff, 900);
  assert.equal(report.covered, 2);
  assert.equal(report.rows[0].count, 2);
  assert.equal(report.rows[0].latest.unit, 3);
  assert.equal(report.rows[0].low.unit, 2);
});

test("reminders require a confirmed date, honor calendar days and expire", async () => {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const label = tomorrow.toLocaleDateString("en-US");
  const r = await simulate({ adapter: ctx => {
    ctx.rememberExpiry("Exp. 02/31/26", 99);
    ctx.rememberExpiry("No date", 80);
    ctx.rememberExpiry("Expires " + label, 3);
    ctx.rememberExpiry("Expires " + label, 2, true);
  } });
  assert.equal(expiryMessage("CVS", r.expiring), "CVS · $2 ExtraBucks expire tomorrow if unused.");
  assert.equal(expiryMessage("CVS", r.expiring, r.expiring.end + 1), "");
  assert.equal(expiryMessage("CVS", r.expiring, r.expiring.end - 6 * 864e5), "");
});

test("digital comparisons expire, discard unrelated barcodes and never imply redemption", () => {
  const now = Date.now();
  const items = [{ upc: "12345678" }];
  const matches = digitalMatches([
    { amount: 2, upcs: ["12345678", "23456789"] },
    { amount: 3, upcs: ["12345678"], until: now - 1 },
    { amount: 4, upcs: ["23456789"] },
  ], items, now);
  assert.deepEqual(matches, [{ amount: 2, upc: "12345678", until: now + 864e5 }]);
});

test("Target reaches later coupons after an empty grid page and stops on a rate limit", async () => {
  let pages = 0, saves = 0;
  const r = await simulate({ adapter: "target", fetch: async (_, init) => {
    if (init.method === "POST") {
      saves++;
      return new Response(null, { status: 429 });
    }
    pages++;
    const deals = pages === 1 ? [{}] : [1, 2, 3].map(id => ({ circle_offer: {
      id, offer_status: "active", auto_applied: id === 3,
    } }));
    return Response.json({ data: { recommended_deals: { deals, pagination: { next_token: "same" } } } });
  } });
  assert.equal(pages, 2);
  assert.equal(saves, 1);
  assert.equal(r.status, "blocked");
  assert.equal(r.already, 1);
});

test("Target distinguishes an unavailable list from an empty list", async () => {
  const r = await simulate({ adapter: "target", fetch: async () => Response.json({ data: {} }) });
  assert.equal(r.status, "error");
  assert.equal(r.clipped, 0);
});

test("Target treats a repeated numeric ID and its saved string ID as one offer", async () => {
  const deals = [42, "42"].map(id => ({ circle_offer: { id, offer_status: "active", added: id === "42" } }));
  const r = await simulate({ adapter: "target", fetch: async () => Response.json({ data: { recommended_deals: { deals } } }) });
  assert.equal(r.status, "ok");
  assert.equal(r.total, 1);
  assert.equal(r.already, 1);
  assert.equal(r.clipped, 0);
});

async function albertsons(offers, opts = {}, status = 200) {
  let lists = 0;
  const requests = [];
  const r = await simulate({ adapter: "albertsons", opts, fetch: async (url, init) => {
    if (!init.body) {
      lists++;
      return Response.json({ offers });
    }
    const { items } = JSON.parse(init.body);
    requests.push(items);
    return Response.json({ items: [{ status: 1 }] }, { status });
  } });
  assert.equal(lists, 1);
  return { r, requests };
}

test("Albertsons clips once per program and ID, preserving duplicate barcode coverage", async () => {
  const offers = [
    { offerId: 1, title: "Save $2", upc: "12345678" },
    { offerId: "1", offerPgm: "SC", title: "Save $2", upc: "23456789" },
    { offerId: "1", offerPgm: "MF", title: "Save $5" },
    { offerId: 2, title: "Save $10" }, { offerId: 2, status: "C" },
    { offerId: 3, deleted: true },
  ];
  const { r, requests } = await albertsons(offers, { compare: true });
  assert.deepEqual([r.total, r.already, r.clipped, r.savings], [3, 1, 2, 7]);
  assert.deepEqual(requests, ["MF", "SC"].map(itemType =>
    ["C", "L"].map(clipType => ({ itemType, clipType, itemId: "1" }))));
  assert.deepEqual(r.digital.flatMap(o => o.upcs), ["12345678", "23456789"]);
  const ranked = await albertsons(offers, { smart: true, rank: labels => {
    assert.deepEqual(labels, ["Save $5", "Save $2"]);
    return [1, 0];
  } });
  assert.equal(ranked.requests[0][0].itemType, "SC");
  assert.equal(ranked.r.digital, undefined);
});

test("Albertsons rechecks the gallery, skips saved offers and stops at the first block", async () => {
  const offers = { a: { offerId: "a", status: "C" }, b: { offerId: "b", status: "C" } };
  const saved = await albertsons(offers);
  assert.equal(saved.requests.length, 0);
  assert.equal(saved.r.already, 2);
  offers.a.status = offers.b.status = "U";
  const blocked = await albertsons(offers, {}, 429);
  assert.equal(blocked.requests.length, 1);
  assert.equal(blocked.r.status, "blocked");
  assert.equal((await albertsons(null)).r.status, "error");
});

test("receipt sync stops at the first rate limit and does not read the next receipt", async () => {
  const window = new EventTarget();
  const requests = [];
  window.fetch = async (_, init) => {
    const { params } = JSON.parse(init.body);
    requests.push(params.id || "list");
    if (params.id) return new Response(null, { status: 429 });
    return Response.json({ receipts: [42, "first", "second"].map(_id => ({
      _id, source: "INSTORE", posDateTime: new Date().toISOString(),
    })) });
  };
  const location = new URL("https://example.org/order-account/orders");
  vm.runInNewContext(source("content/albertsons-purchases.js"), { window, URL, location, CustomEvent, setTimeout() {} });
  const send = (type, detail) => window.dispatchEvent(new CustomEvent("gbc:" + type, { detail: JSON.stringify(detail) }));
  window.addEventListener("gbc:sleep", e => send("wake", JSON.parse(e.detail).id));
  await window.fetch("/order-account/api/instore", { body: JSON.stringify({ params: { clubcard: "demo" }, token: "fixture" }) });
  const done = new Promise(resolve => window.addEventListener("gbc:purchases", e => resolve(JSON.parse(e.detail))));
  send("sync-purchases", { known: ["42"] });
  assert.equal((await done).error, "blocked");
  assert.deepEqual(requests, ["list", "list", "first"]);
});

test("cancelled tab startup cannot reload or send a late run", async () => {
  let active = true, attempts = 0, reloads = 0;
  const sandbox = vm.createContext({
    chrome: { tabs: {
      sendMessage: async () => { attempts++; active = false; return { ready: false }; },
      reload: async () => { reloads++; },
    } },
    active: () => active, wait: async () => {}, waitForLoad: async () => {},
  });
  const code = source("background.js").match(/async function askTab[\s\S]*?\n\}/)[0];
  assert.equal(await vm.runInContext(code + "\naskTab(1, {}, 0, active)", sandbox), false);
  assert.equal(attempts, 1);
  assert.equal(reloads, 0);
});

test("progress updates use a single initial read and preserve concurrent changes", async () => {
  let notify, complete, reads = 0;
  const chrome = { storage: {
    onChanged: { addListener: fn => { notify = fn; } },
    local: { get: () => { reads++; return new Promise(resolve => { complete = resolve; }); } },
  } };
  const watch = vm.runInNewContext(source("util.js").replace(/^export /gm, "") + "\nwatchStorage", { chrome });
  const updates = [];
  const ready = watch(["live", "history"], (data, keys) => updates.push({ data, keys }));
  notify({ live: { newValue: 1 } }, "local");
  complete({ live: 0, history: ["previous"] });
  await ready;
  for (let i = 2; i <= 100; i++) notify({ live: { newValue: i } }, "local");
  notify({ live: { newValue: 101 } }, "sync");
  notify({ other: { newValue: 102 } }, "local");
  notify({ live: { oldValue: 100 } }, "local");
  assert.equal(reads, 1);
  assert.equal(updates.length, 101);
  assert.equal(updates[0].data.live, 1);
  assert.equal(updates[99].data.live, 100);
  assert.equal(updates[100].data.live, undefined);
  assert.equal(updates[100].data.history[0], "previous");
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
    expiryMessage, STORES: [], sortStores: () => [], runnable: () => true, liveMap: () => ({}),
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
