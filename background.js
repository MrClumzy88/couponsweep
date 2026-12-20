// Runs stores: opens (or reuses) each store's coupon page, tells the
// page-world runner to go, and waits for its result.
//
// Different sites run at the same time, in "lanes": each family of stores that
// clips through the site's own API (H-E-B, Target, Kroger banners, Albertsons
// banners) gets its own lane, and every store whose adapter presses the page's
// buttons (`drivesPage` in stores.js) shares one lane, since scrolling and
// clicking need a page that's rendering. Stores in one lane go one at a time,
// so each site still sees one coupon at a time with the usual pauses.
//
// Storage (chrome.storage.local):
//   settings: { enabled: {heb: true, …}, pinned: {heb: true, …}, order: [ids], daily: false,
//              dailyHour: 0–23 to run at that hour, or null for any time,
//              notify: true (summary notification after the daily run),
//              acknowledged: true once the user accepts the popup's notice }
//   results:  { heb: {status, total, already, clipped, failed, savings, message, at}, … }
//   history:  [{ store, at, clipped, savings }, …] one entry per run that clipped
//             something, kept for about a year (the popup's monthly total)
//   live:     { heb: "Clipping… 12 clipped.", … } for stores running now, else null

import { STORES, storeById, runnable, sortStores } from "./stores.js";
import { ibottaStoreUrl } from "./rebates.js";
import { receiptInsights, digitalMatches, priorityOrder, usualItems, matchUsual, matchReceipts, matchC51, matchCouponsCom, buildStacks, fetchList } from "./matcher.js";
import { fetchC51Offers, toMatcherOffers, c51Week } from "./checkout51.js";
import { DAY, expiryMessage, wait, money, plural, liveMap } from "./util.js";

const RUN_TIMEOUT_MS = 60 * 60 * 1000; // Walmart's search pass can run long.
const DAILY_ALARM = "daily-clip";
const NOTIFICATION = "run-summary";
const HISTORY_DAYS = 400;
const pending = new Map(); // tabId -> { storeId, resolve(result) }
const activeBatches = new Set(); // active enqueue runStates
let queue = Promise.resolve();

async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return {
    enabled: Object.fromEntries(STORES.map((s) => [s.id, settings?.enabled?.[s.id] ?? false])),
    acknowledged: !!settings?.acknowledged,
    daily: !!settings?.acknowledged && !!settings?.daily,
    dailyHour: Number.isInteger(settings?.dailyHour) ? settings.dailyHour : null,
    notify: settings?.notify ?? true,
    priorities: settings?.priorities || {},
    riskAccepted: settings?.riskAccepted || {},
    // Checked stores in the order the popup shows them.
    checkedInOrder: sortStores(STORES, settings).filter((s) => !s.rebate).map((s) => s.id).filter((id) => settings?.enabled?.[id]),
  };
}

// Several stores run at once, so read-modify-write storage updates go through
// one chain to keep them from overwriting each other.
let storageChain = Promise.resolve();
function update(key, fn) {
  storageChain = storageChain
    .then(async () => {
      const current = (await chrome.storage.local.get(key))[key];
      await chrome.storage.local.set({ [key]: fn(current) });
    })
    .catch((e) => console.error("[CouponSweep]", e));
  return storageChain;
}

const setLive = (storeId, text) => update("live", (live) => ({ ...liveMap(live), [storeId]: text }));
function clearLive(storeId) {
  return update("live", (live) => {
    const { [storeId]: _, ...rest } = liveMap(live);
    return Object.keys(rest).length ? rest : null;
  });
}

// A run, or one store in it, that the user stopped.
const isStopped = (runState, storeId) => !!(runState?.cancelled || runState?.stoppedStores?.has(storeId));
const stoppedResult = (message = "Stopped.") => ({ status: "stopped", message });

// Saves a store's result and, if it clipped anything, adds it to the history.
function record(storeId, result) {
  const at = Date.now();
  update("results", (results = {}) => {
    const last = results[storeId]?.expiring;
    // BJ's and Walgreens remove the button after a clip. Preserve the nearest
    // previously seen date until it lapses. CVS rechecks all on-card rewards.
    if (["walgreens", "bjs"].includes(storeId) && last?.end >= at &&
        (!result.expiring || last.end < result.expiring.end ||
        (last.end === result.expiring.end && last.amount > result.expiring.amount))) {
      result.expiring = last;
    }
    return { ...results, [storeId]: { ...result, at } };
  });
  if (result.clipped > 0) {
    const cutoff = at - HISTORY_DAYS * DAY;
    update("history", (history = []) => [
      ...history.filter((h) => h.at >= cutoff),
      { store: storeId, at, clipped: result.clipped, savings: Math.round((result.savings || 0) * 100) / 100 },
    ]);
  }
  return clearLive(storeId);
}

function waitForLoad(tabId, timeoutMs = 30000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      resolve();
    };
    const onUpdated = (id, info, tab) => {
      if (id === tabId && info.status === "complete" && tab?.url !== "about:blank" && !tab?.pendingUrl) done();
    };
    const onRemoved = (id) => { if (id === tabId) done(); };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId)
      .then((t) => { if (t.status === "complete" && !t.pendingUrl && t.url !== "" && t.url !== "about:blank") done(); })
      .catch(done);
  });
}

// Sends `msg` to a tab's content scripts once a second until they answer
// { ready: true } (they load at document_idle), up to 20 tries. A tab left
// from before the extension was reloaded or updated still runs the old
// scripts and never answers, so it's reloaded once after try `reloadAt`.
async function askTab(tabId, msg, reloadAt, active) {
  for (let i = 0; i < 20; i++) {
    if (!active()) return false;
    try {
      if ((await chrome.tabs.sendMessage(tabId, msg))?.ready) return true;
    } catch {}
    if (!active()) return false;
    if (i === reloadAt) {
      await chrome.tabs.reload(tabId).catch(() => {});
      await waitForLoad(tabId);
    }
    await wait(1000);
  }
  return false;
}

// ── Rebates: receipts → matching Ibotta offers ────────────────────────────
// Storage:
//   purchases:    { receipts: { <id>: {id, at, banner, store, total, items} }, syncedAt (last change) }
//                 your in-store receipts from Albertsons-family sites (120 days)
//   ibottaOffers: { <ibotta retailer id>: { at, offers: [...] } }
//   rebates:      { at, usual: [...], receipts: [...] } what the popup shows
// All of it stays in chrome.storage.local.

const PURCHASE_DAYS = 120;
const pendingPurchases = new Map(); // tabId -> { storeId, resolve(data) }
const ALBERTSONS = STORES.filter((s) => s.adapter === "albertsons");
const ibottaRetailerId = (storeId) => ibottaStoreUrl(storeId)?.match(/\/(\d+)$/)?.[1] || null;

// Opens the purchases page on an Albertsons-family site (one account covers
// every banner) and reads any receipts not already saved.
async function syncPurchases(checkedInOrder, stopped) {
  const site = ALBERTSONS.find((s) => checkedInOrder.includes(s.id)) || ALBERTSONS[0];
  const url = `https://${site.host}/order-account/orders`;
  const { purchases = { receipts: {} } } = await chrome.storage.local.get("purchases");
  const existing = (await chrome.tabs.query({ url: `${url}*` }))[0];
  const tab = existing || await chrome.tabs.create({ url, active: false });
  await setLive("ibotta", `Reading your ${site.name} receipts…`);
  await waitForLoad(tab.id);
  const data = await new Promise((resolve) => {
    if (stopped()) return resolve({ error: "stopped", message: "Stopped." });
    // Give up after 3 minutes without word from the page (each receipt read
    // resets it), instead of sitting on "Reading…" for 10 minutes.
    let timer;
    const settle = (d) => { clearTimeout(timer); resolve(d); };
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => settle({ error: "error", message: `${site.name}'s purchases page stopped answering. Open ${site.host}/order-account/orders, check you're signed in, and try again.` }), 3 * 60 * 1000);
    };
    touch();
    pendingPurchases.set(tab.id, { storeId: "ibotta", touch, resolve: settle });
    // Only a tab that was already open can have the old scripts.
    askTab(tab.id, { type: "gbc-sync-purchases", known: Object.keys(purchases.receipts), days: PURCHASE_DAYS }, existing ? 2 : null,
      () => !stopped() && pendingPurchases.get(tab.id)?.resolve === settle)
      .then((ok) => { if (!ok) settle({ error: "error", message: `${site.name}'s purchases page didn't load.` }); });
  });
  pendingPurchases.delete(tab.id);
  if (!existing && (!data.error || data.error === "stopped")) chrome.tabs.remove(tab.id).catch(() => {});
  if (data.error) return { ...data, site };

  const cutoff = Date.now() - (PURCHASE_DAYS + 30) * DAY;
  const cached = Object.values(purchases.receipts);
  if (!data.receipts?.length && cached.every(r => Date.parse(r.at) >= cutoff)) {
    return { receipts: cached, added: 0, site };
  }
  const receipts = Object.fromEntries(
    [...cached, ...(data.receipts || [])]
      .filter((r) => Date.parse(r.at) >= cutoff)
      .map((r) => [r.id, r]),
  );
  await chrome.storage.local.set({ purchases: { receipts, syncedAt: Date.now() } });
  return { receipts: Object.values(receipts), added: (data.receipts || []).length, site };
}

// ── Receipt image (content/albertsons-receipt.js) ─────────────────────────
// Scrolls through an Albertsons-family receipt-details page, screenshots
// each screenful and stitches the receipt block into one PNG (data URL).
// captureVisibleTab only sees the tab that's showing, and Chrome allows about
// two captures a second.
async function captureReceipt(tabId) {
  let tab = await chrome.tabs.get(tabId);
  if (!tab.active) tab = await chrome.tabs.update(tabId, { active: true });
  const ask = (m) => chrome.tabs.sendMessage(tabId, m);
  let g = null;
  for (let i = 0; i < 20 && !(g && !g.error); i++) {
    try { g = await ask({ type: "receipt-geometry" }); } catch {}
    if (!g || g.error) await wait(500);
  }
  if (!g || g.error) return { error: g?.error || "The receipt page didn't load." };
  try {
    const shots = [];
    for (let y = g.top; y < g.top + g.height; y += g.vh) {
      const { y: at } = await ask({ type: "receipt-scroll", y });
      const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      shots.push({ at, bitmap: await createImageBitmap(await (await fetch(url)).blob()) });
      await wait(600);
    }
    const dpr = g.dpr || 1;
    const s = Math.min(dpr, 2);
    const canvas = new OffscreenCanvas(Math.round(g.width * s), Math.round(g.height * s));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const { at, bitmap } of shots) {
      // This screenful shows the page from `at` to `at + vh`.
      const from = Math.max(g.top, at);
      const to = Math.min(g.top + g.height, at + g.vh);
      if (to <= from) continue;
      ctx.drawImage(bitmap,
        Math.round(g.left * dpr), Math.round((from - at) * dpr), Math.round(g.width * dpr), Math.round((to - from) * dpr),
        0, Math.round((from - g.top) * s), Math.round(g.width * s), Math.round((to - from) * s));
    }
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { image: `data:image/png;base64,${btoa(bin)}`, barcode: g.barcode, date: g.date };
  } catch (e) {
    return { error: `Couldn't take the picture: ${e?.message || e}. Open the receipt, then press Save receipt image in CouponSweep.` };
  } finally {
    ask({ type: "receipt-restore" }).catch(() => {});
  }
}

// Checkout 51 for one receipt: open its receipt page, picture it, then open
// the upload page with that picture attached and the matching offers ticked
// (content/checkout51.js). The user checks it and submits.
async function prepareC51({ tx, host, ids = [], label, tabId }) {
  let tab = tabId ? await chrome.tabs.get(tabId) : null;
  if (!tab) {
    tab = await chrome.tabs.create({ url: `https://${host}/order-account/orders/instore/${tx}/receipt-details`, active: true });
    await waitForLoad(tab.id);
  }
  const shot = await captureReceipt(tab.id);
  await chrome.storage.local.set({ c51Prefill: { ids, label, at: Date.now(), image: shot.image || null, imageName: `receipt-${(shot.date || "").replace(/[^\w]+/g, "-") || tx || "albertsons"}.png` } });
  await chrome.tabs.create({ url: "https://www.checkout51.com/account/upload", active: true });
  return shot.error ? { error: shot.error } : { ok: true };
}

const offerLink = (o) => `https://ibotta.com/offers/${encodeURIComponent(String(o.name || "offer").replace(/[^\w]+/g, "_"))}/${o.id}`;
const slim = (o) => ({ id: o.id, name: o.name, value: o.value, amount: o.amount, description: o.description, activated: o.activated, url: offerLink(o) });

// coupons.com printables: the list the printable page loads, saved by
// content/couponscom.js. Refreshed by opening the page in the background
// when it's more than 12 hours old.
async function couponsComOffers() {
  const fresh = (c) => c && Date.now() - c.at < 12 * 3600e3;
  let { couponsCom } = await chrome.storage.local.get("couponsCom");
  if (fresh(couponsCom)) return couponsCom.offers;
  const tab = await chrome.tabs.create({ url: "https://www.coupons.com/printable", active: false });
  for (let i = 0; i < 40; i++) {
    await wait(500);
    ({ couponsCom } = await chrome.storage.local.get("couponsCom"));
    if (fresh(couponsCom)) break;
  }
  chrome.tabs.remove(tab.id).catch(() => {});
  if (!fresh(couponsCom)) throw new Error("coupons.com didn't load its coupons");
  return couponsCom.offers;
}

// Find my rebates: read your receipts, then Checkout 51 (read-only), Fetch
// (a reminder list) and, only if the user accepted its warning, Ibotta:
// read each store's Ibotta offers, then add only the offers that exactly
// match what you buy (before you shop: works with a linked store card) or
// bought in the last 7 days (scan that receipt in the Ibotta app).
async function runIbotta(store, auto, foreground, runState) {
  const stopped = () => isStopped(runState, store.id);
  const fail = async (status, message) => { const r = { status, message }; await record(store.id, r); return r; };
  const { riskAccepted, checkedInOrder } = await getSettings();
  const ibottaOn = !!riskAccepted[store.id];
  // Which step the rebates page shows as "now" (rebates-page.js STEPS).
  const step = (n) => chrome.storage.local.set({ rebateStep: { n, ibottaOn, at: Date.now() } });
  await step(1);

  // 1. Receipts, Checkout 51 offers, and coupons.com offers (fetched in parallel).
  const c51Task = fetchC51Offers().then((raw) => raw.flatMap(toMatcherOffers));
  const ccTask = couponsComOffers();
  const sync = await syncPurchases(checkedInOrder, stopped);
  if (sync.error || stopped()) {
    c51Task.catch(() => {});
    ccTask.catch(() => {});
    if (sync.error) return fail(sync.error, sync.error === "stopped" ? sync.message : `${sync.site.name}: ${sync.message}`);
    return fail("stopped", "Stopped.");
  }
  const receipts = sync.receipts;
  const recent = receipts.filter((r) => Date.now() - Date.parse(r.at) <= PURCHASE_DAYS * DAY);

  // 2. Checkout 51, Fetch and coupons.com.
  await step(2);
  await setLive(store.id, "Checking Checkout 51 and coupons.com…");
  const myItems = usualItems(recent);
  const [c51Res, ccRes] = await Promise.allSettled([c51Task, ccTask]);
  if (stopped()) return fail("stopped", "Stopped.");
  const c51 = c51Res.status === "fulfilled"
    ? matchC51(recent, c51Res.value, { items: myItems, week: c51Week(), hostOf: (id) => storeById(id)?.host })
    : { error: `Couldn't read Checkout 51's offers: ${c51Res.reason?.message || c51Res.reason}` };
  const fetchReceipts = fetchList(recent);
  const couponsCom = ccRes.status === "fulfilled"
    ? { usual: matchCouponsCom(ccRes.value, myItems) }
    : { error: `Couldn't read coupons.com: ${ccRes.reason?.message || ccRes.reason}`, usual: [] };
  const { centsOff, covered } = receiptInsights(recent);
  const base = { at: Date.now(), receiptsRead: receipts.length, markdowns: { centsOff, covered }, c51, fetch: fetchReceipts, couponsCom };
  const stacksFor = (ibottaUsual) => buildStacks(myItems, { "coupons.com": couponsCom.usual, "Checkout 51": c51.usual, Ibotta: ibottaUsual });
  if (!ibottaOn) {
    await chrome.storage.local.set({ rebates: { ...base, ibottaOff: true, usual: [], receipts: [], stacks: stacksFor([]) } });
    const n = (c51.receipts || []).length;
    return fail("ok", `Checked ${receipts.length} receipts. ${n ? `${n} to upload to Checkout 51. ` : ""}${fetchReceipts.length} to scan in Fetch. Ibotta is off.`);
  }

  // 3. Which Ibotta store pages: where you shop (receipts) plus checked
  // stores, by Ibotta retailer id (the first banner's page stands for all).
  const retailers = new Map(); // retailer id -> [store ids]
  for (const id of new Set([...recent.map((r) => r.banner), ...checkedInOrder])) {
    const rid = ibottaRetailerId(id);
    if (rid) retailers.set(rid, [...(retailers.get(rid) || []), id]);
  }
  if (!retailers.size) return fail("error", "None of your stores are on Ibotta yet.");
  const ibottaPage = (rid, opts) => runStore({ ...store, url: ibottaStoreUrl(retailers.get(rid)[0]) }, auto, foreground, false, opts, runState);

  // Read each store's offers (content/ibotta.js sends them as gbc:offers).
  await step(3);
  for (const rid of retailers.keys()) {
    if (stopped()) return fail("stopped", "Stopped.");
    const r = await ibottaPage(rid, { mode: "scan" });
    if (r.status !== "ok") return fail(r.status, r.message);
  }
  const { ibottaOffers = {} } = await chrome.storage.local.get("ibottaOffers");
  const offersOf = (rid) => ibottaOffers[rid]?.offers || [];

  // 4. Match.
  const usual = [];
  for (const [rid, banners] of retailers) {
    const items = usualItems(recent.filter((r) => banners.includes(r.banner)));
    for (const m of matchUsual(items, offersOf(rid))) {
      usual.push({ store: storeById(banners[0])?.name || banners[0], retailerId: rid, level: m.level, why: m.why, items: m.items, offer: slim(m.offer) });
    }
  }
  const toScan = matchReceipts(recent, (banner) => offersOf(ibottaRetailerId(banner))).map((x) => ({
    ...x,
    retailerId: ibottaRetailerId(x.receipt.banner),
    hits: x.hits.map((h) => ({ level: h.level, why: h.why, items: h.items, offer: slim(h.offer) })),
  }));

  // 5. Add the exact matches that aren't on the list yet, one store page at a time.
  await step(4);
  const addIds = new Map(); // retailer id -> Set of offer ids
  const want = (rid, o) => { if (!o.activated) addIds.set(rid, (addIds.get(rid) || new Set()).add(o.id)); };
  for (const m of usual) if (m.level === "exact") want(m.retailerId, m.offer);
  for (const x of toScan) for (const h of x.hits) if (h.level === "exact") want(x.retailerId, h.offer);
  const sum = { status: "ok", total: 0, already: 0, clipped: 0, failed: 0, savings: 0 };
  for (const ids of addIds.values()) sum.total += ids.size;
  for (const [rid, ids] of addIds) {
    if (stopped()) { Object.assign(sum, stoppedResult()); break; }
    const r = await ibottaPage(rid, { mode: "add", ids: [...ids] });
    sum.clipped += r.clipped || 0;
    sum.failed += r.failed || 0;
    if (r.status === "partial") sum.status = "partial";
    else if (r.status !== "ok") { sum.status = r.status; sum.message = r.message; break; }
  }

  await chrome.storage.local.set({ rebates: { ...base, usual, receipts: toScan, stacks: stacksFor(usual) } });
  // The same offer comes back once per store (Albertsons, Tom Thumb…); count it once.
  const exact = new Set(usual.filter((m) => m.level === "exact").map((m) => `${m.offer.name}|${m.offer.value}`)).size;
  const scans = toScan.filter((x) => x.hits.some((h) => h.level === "exact")).length;
  sum.message ??= `${plural(exact, "rebate")} for things you buy` +
    (sum.clipped ? ` (${sum.clipped} added)` : "") +
    (scans ? `; ${plural(scans, "receipt")} to scan in Ibotta` : "") +
    ((c51.receipts || []).length ? `; ${c51.receipts.length} for Checkout 51` : "") +
    `; ${fetchReceipts.length} to scan in Fetch.`;
  if (sum.status === "partial") sum.message += " " + sum.failed + " failed to add.";
  await record(store.id, sum);
  return sum;
}

// A tab that's already on the store's run page. Single-page sites keep every
// screen on one path, so the #route has to match too.
async function findStoreTab(store) {
  const { pathname, hash } = new URL(store.url);
  const route = (h) => h.split("?")[0];
  return (await chrome.tabs.query({ url: `https://${store.host}/*` })).find((t) => {
    if (!t.url) return false;
    const u = new URL(t.url);
    return u.pathname === pathname && (!hash || route(u.hash) === route(hash));
  });
}

// Runs one store in its tab and returns its result. `save` records the
// result for the popup; Ibotta's store pages (save false) are steps of
// runIbotta, which records one result for the whole run.
async function runStore(store, auto, foreground, save = true, opts = {}, runState = null) {
  if (store.id === "ibotta" && save) return runIbotta(store, auto, foreground, runState);
  const end = async (result) => {
    if (save) await record(store.id, result);
    return result;
  };
  if (isStopped(runState, store.id)) return end(stoppedResult());

  // Reuse a tab that's already on the coupon page; never navigate away from
  // whatever else the user has open on that site.
  const existing = await findStoreTab(store);
  const tab = existing || await chrome.tabs.create({ url: store.url, active: foreground });
  await setLive(store.id, "Opening page…");
  await waitForLoad(tab.id);
  if (isStopped(runState, store.id)) {
    if (!existing) chrome.tabs.remove(tab.id).catch(() => {});
    return end(stoppedResult());
  }
  // Ibotta sends signed-out visitors (and new devices) to its sign-in site,
  // where the clipper doesn't load.
  const landed = await chrome.tabs.get(tab.id).catch(() => null);
  if (landed?.url && new URL(landed.url).hostname.startsWith("authenticate.")) {
    return end({ status: "login", message: `Sign in to ${store.name.replace(/ \(.*\)$/, "")} (and finish any check it asks for), then run again.` });
  }

  const priorities = ["kroger", "albertsons", "target", "heb", "walgreens", "bjs"].includes(store.adapter)
    ? (await getSettings()).priorities : {};
  const compare = !!priorities.compare && ["albertsons", "kroger", "target", "heb"].includes(store.adapter);
  const smart = !!(priorities.basket || priorities.usual || (priorities.fuel && store.adapter === "kroger"));
  if (isStopped(runState, store.id)) {
    if (!existing) chrome.tabs.remove(tab.id).catch(() => {});
    return end(stoppedResult());
  }
  const result = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.sendMessage(tab.id, { type: "gbc-stop" }).catch(() => {});
      resolve({ status: "error", message: "Timed out." });
    }, RUN_TIMEOUT_MS);
    const settle = (r) => { clearTimeout(timer); resolve(r); };
    pending.set(tab.id, { storeId: store.id, resolve: settle, priorities: smart ? priorities : null });
    askTab(tab.id, { type: "gbc-run", auto, opts: { ...opts, smart, compare } }, 4,
      () => !isStopped(runState, store.id) && pending.get(tab.id)?.resolve === settle).then((ok) => {
      if (!ok && isStopped(runState, store.id)) return settle(stoppedResult());
      if (!ok) settle({ status: "error", message: "The page didn't load the clipper. Reload it and try again." });
    });
  });
  pending.delete(tab.id);

  const offers = result.digital;
  delete result.digital;
  if (compare && Array.isArray(offers)) {
    try {
      const { purchases, settings } = await chrome.storage.local.get(["purchases", "settings"]);
      if (settings?.priorities?.compare && purchases?.receipts) {
        result.matches = digitalMatches(offers.slice(0, 500), usualItems(Object.values(purchases.receipts)));
      }
    } catch { /* Optional comparisons must not change the clipping result. */ }
  }

  // Leave the tab open when the user has to do something in it.
  if (!existing && auto && ["ok", "full"].includes(result.status)) chrome.tabs.remove(tab.id).catch(() => {});

  if (!save) await setLive(store.id, result.message || "Next store…");
  return end(result);
}

// Groups stores into lanes (see the top of this file), keeping their order.
function lanesFor(storeIds) {
  const lanes = new Map();
  for (const id of storeIds) {
    const store = storeById(id);
    if (!store || !runnable(store)) continue;
    const key = store.drivesPage ? "page" : `api:${store.adapter}`;
    if (!lanes.has(key)) lanes.set(key, []);
    lanes.get(key).push(store);
  }
  return lanes;
}

// Chrome stops an idle background worker after about 30 seconds, and waiting
// on a page (a timer) doesn't count as activity. A stopped worker loses the
// run but leaves `live` saying "Reading…" forever, so ping an extension API
// while anything runs.
let keepAwake = null;
function startKeepAwake() {
  keepAwake ??= setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
}
function stopKeepAwake() {
  if (activeBatches.size) return;
  clearInterval(keepAwake);
  keepAwake = null;
}

function enqueue(storeIds, auto) {
  const runState = { cancelled: false, stoppedStores: new Set() };
  activeBatches.add(runState);
  startKeepAwake();
  queue = queue.then(async () => {
    const lanes = lanesFor(storeIds);
    const single = [...lanes.values()].flat().length === 1;
    const outcomes = [];
    await Promise.all([...lanes].map(async ([key, stores]) => {
      for (const store of stores) {
        if (runState.cancelled) break;
        if (runState.stoppedStores.has(store.id)) continue;
        // A manual run brings the page-driving stores to the front, as before;
        // API stores don't need to be seen, so they open behind it.
        const foreground = !auto && (single || key === "page");
        let result;
        try {
          result = await runStore(store, auto, foreground, true, {}, runState);
        } catch (error) {
          console.error("[CouponSweep]", store.id, error);
          result = { status: "error", message: "Couldn't finish this store. Please try again." };
          await record(store.id, result);
        }
        outcomes.push({ store, result });
      }
    }));
    // Report in the popup's order, not the order the lanes finished in.
    outcomes.sort((a, b) => storeIds.indexOf(a.store.id) - storeIds.indexOf(b.store.id));
    await finish(outcomes, auto);
  }).catch((e) => console.error("[CouponSweep]", e))
    .finally(() => { activeBatches.delete(runState); stopKeepAwake(); });
  return queue;
}

const NEEDS = { login: "sign in", blocked: "blocked, try later", error: "error", stopped: "stopped" };

// Badge and (after the daily run) a notification summing up the whole run.
async function finish(outcomes, auto) {
  const clipped = outcomes.reduce((n, o) => n + (o.result.clipped || 0), 0);
  const savings = outcomes.reduce((n, o) => n + (o.result.savings || 0), 0);
  const attention = outcomes.filter(({ result }) => result.status !== "ok" || result.failed);
  const reason = (r) => {
    if (r.status === "full") return "card full, " + r.remaining + " unclipped";
    if (r.failed && ["ok", "partial"].includes(r.status)) return r.failed + " failed";
    return NEEDS[r.status] || r.status;
  };

  // "!" (not just a colour) when a store needs the user.
  chrome.action.setBadgeBackgroundColor({ color: attention.length ? "#b45309" : "#16a34a" });
  chrome.action.setBadgeText({ text: attention.length ? "!" : clipped ? String(clipped) : "" });

  const { notify } = await getSettings();
  if (!auto || !notify) return;
  const reminders = outcomes.filter(o => expiryMessage(o.store.name, o.result.expiring));
  if (!clipped && !attention.length && !reminders.length) return;

  const lines = [];
  if (clipped) {
    const perStore = outcomes.filter((o) => o.result.clipped).map((o) => `${o.store.name} ${o.result.clipped}`);
    lines.push(`Clipped ${plural(clipped, "coupon")}${savings ? ` (${money(savings)} face value)` : ""}: ${perStore.join(", ")}.`);
  }
  if (attention.length) {
    lines.push(`Check results: ${attention.map((o) => `${o.store.name} (${reason(o.result)})`).join(", ")}.`);
  }
  for (const o of reminders) lines.push(expiryMessage(o.store.name, o.result.expiring));
  chrome.notifications?.create(NOTIFICATION, {
    type: "basic",
    iconUrl: "icons/icon-128.png",
    title: attention.length ? "CouponSweep: check store results" : "CouponSweep daily run done",
    message: lines.join("\n"),
    priority: 0,
  });
  await chrome.storage.local.set({ attentionUrl: attention[0]?.store.url || reminders[0]?.store.url || null });
}

// Clicking the notification opens the first store that needs the user.
chrome.notifications?.onClicked.addListener(async (id) => {
  if (id !== NOTIFICATION) return;
  const { attentionUrl } = await chrome.storage.local.get("attentionUrl");
  if (attentionUrl) chrome.tabs.create({ url: attentionUrl });
  chrome.notifications.clear(id);
});

// The next time the clock reads `hour`:00, local time.
function nextAt(hour, from = Date.now()) {
  const d = new Date(from);
  d.setHours(hour, 0, 0, 0);
  if (d.getTime() <= from) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// Only re-create the daily alarm when it's missing or set up differently:
// re-creating it on every settings change would restart the clock and fire a
// run a minute later each time.
//   "Any time" (dailyHour null): repeats every 24 hours from when it was turned on.
//   At an hour: a one-off alarm for the next time the clock reads that hour,
//   set again after each run, so it stays on the hour across daylight saving.
async function syncAlarm() {
  const { daily, dailyHour } = await getSettings();
  if (!daily) return chrome.alarms.clear(DAILY_ALARM);
  const alarm = await chrome.alarms.get(DAILY_ALARM);
  if (dailyHour == null) {
    if (!alarm?.periodInMinutes) chrome.alarms.create(DAILY_ALARM, { periodInMinutes: 24 * 60, delayInMinutes: 1 });
    return;
  }
  const at = alarm && !alarm.periodInMinutes && new Date(alarm.scheduledTime);
  if (!at || at.getHours() !== dailyHour || at.getMinutes() !== 0) {
    chrome.alarms.create(DAILY_ALARM, { when: nextAt(dailyHour) });
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // At most one ranking per active extension-initiated store run. Never
  // put receipt contents, preferences or purchase counts into page events.
  if (msg.type === "priority-order") {
    const entry = pending.get(sender.tab?.id);
    const prefs = entry?.priorities;
    if (!prefs || sender.frameId !== 0 || !Array.isArray(msg.labels) || msg.labels.length > 6000) return;
    entry.priorities = null;
    const load = prefs.usual ? chrome.storage.local.get("purchases") : Promise.resolve({});
    load.then(({ purchases }) => {
      const labels = msg.labels.map(s => typeof s === "string" ? s.slice(0, 400) : "");
      sendResponse(priorityOrder(labels, prefs, Object.values(purchases?.receipts || {}), storeById(entry.storeId)?.adapter === "kroger"));
    }).catch(() => sendResponse(null));
    return true;
  }
  if (msg.type === "sleep") {
    setTimeout(() => sendResponse(true), Math.min(Number(msg.ms) || 0, 60000));
    return true;
  }
  if (msg.type === "capture-receipt") {
    // From the popup: the receipt page the user is looking at.
    captureReceipt(msg.tabId).then(sendResponse);
    return true;
  }
  if (msg.type === "c51-prepare") {
    prepareC51(msg).then(sendResponse);
    return true;
  }
  if (msg.type === "gbc:offers" && sender.tab && msg.data?.retailerId) {
    // Ibotta's offer list for one store, from content/ibotta.js.
    update("ibottaOffers", (all = {}) => ({ ...all, [msg.data.retailerId]: { at: Date.now(), offers: msg.data.offers || [] } }));
  } else if (msg.type === "gbc:purchases" && sender.tab) {
    pendingPurchases.get(sender.tab.id)?.resolve(msg.data || {});
  } else if (msg.type === "gbc:purchases-progress" && sender.tab) {
    if (!pendingPurchases.has(sender.tab.id)) return;
    pendingPurchases.get(sender.tab.id).touch();
    setLive("ibotta", `Reading receipts… ${msg.data.done} of ${msg.data.of}`);
  } else if (msg.type === "gbc:progress" && sender.tab) {
    setLive(msg.data.store, msg.data.text);
  } else if (msg.type === "gbc:done" && sender.tab) {
    const entry = pending.get(sender.tab.id);
    if (entry) entry.resolve(msg.data);
    else { delete msg.data.digital; record(msg.data.store, msg.data); } // Started from the on-page button rather than the popup.
  } else if (msg.type === "run") {
    // One store, a list of stores (the popup's "try again"), or every checked store.
    const ids = Array.isArray(msg.stores) ? msg.stores.filter((id) => typeof id === "string") : msg.store ? [msg.store] : null;
    getSettings().then(({ checkedInOrder, acknowledged }) => {
      if (acknowledged) enqueue(ids || checkedInOrder, false);
    });
    sendResponse({ ok: true });
  } else if (msg.type === "stop") {
    stopRuns(msg.store || null);
    sendResponse({ ok: true });
  } else if (msg.type === "clear-comparisons") {
    update("results", (results = {}) => {
      for (const result of Object.values(results)) delete result.matches;
      return results;
    });
  } else if (msg.type === "settings-changed") {
    syncAlarm();
  }
});

// A fresh worker has no runs in memory, so anything still marked as running
// was cut off (Chrome stopped the worker, or the extension was reloaded).
async function clearInterrupted() {
  const { live } = await chrome.storage.local.get("live");
  if (!live || activeBatches.size) return;
  for (const id of Object.keys(liveMap(live))) await record(id, { status: "error", message: "Interrupted. Press run again." });
  await chrome.storage.local.set({ live: null });
}
clearInterrupted();

function stopRuns(storeId = null) {
  if (!activeBatches.size) { clearInterrupted(); return; }
  for (const r of activeBatches) {
    if (storeId) r.stoppedStores.add(storeId);
    else r.cancelled = true;
  }
  for (const [tabId, entry] of pending) {
    if (storeId && entry.storeId !== storeId) continue;
    chrome.tabs.sendMessage(tabId, { type: "gbc-stop" }).catch(() => {});
    setTimeout(() => {
      if (pending.get(tabId) === entry) {
        pending.delete(tabId);
        entry.resolve(stoppedResult());
      }
    }, 1500);
  }
  for (const [tabId, entry] of pendingPurchases) {
    if (storeId && entry.storeId !== storeId) continue;
    pendingPurchases.delete(tabId);
    chrome.tabs.sendMessage(tabId, { type: "gbc-stop" }).catch(() => {});
    entry.resolve({ error: "stopped", message: "Stopped." });
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  const entry = pending.get(tabId);
  if (entry) {
    pending.delete(tabId);
    entry.resolve(stoppedResult("Stopped (tab closed)."));
  }
  const purchase = pendingPurchases.get(tabId);
  if (purchase) {
    pendingPurchases.delete(tabId);
    purchase.resolve({ error: "stopped", message: "Stopped (tab closed)." });
  }
});

// Prefills for the Checkout 51 and coupons.com pages last 30 minutes.
async function clearStaleTemp() {
  const keys = ["c51Prefill", "ccPrefill"];
  const temp = await chrome.storage.local.get(keys);
  const stale = keys.filter((k) => temp[k] && (!temp[k].at || Date.now() - temp[k].at > 30 * 60 * 1000));
  if (stale.length) await chrome.storage.local.remove(stale);
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== DAILY_ALARM) return;
  const { checkedInOrder, dailyHour, daily } = await getSettings();
  if (!daily) return;
  // A one-off alarm is gone once it fires; set tomorrow's.
  if (dailyHour != null) chrome.alarms.create(DAILY_ALARM, { when: nextAt(dailyHour) });
  enqueue(checkedInOrder.filter((id) => !storeById(id)?.noDaily), true);
});

function onBoot() {
  chrome.storage.local.set({ live: null });
  clearStaleTemp();
  syncAlarm();
}
chrome.runtime.onInstalled.addListener(onBoot);
chrome.runtime.onStartup.addListener(onBoot);
