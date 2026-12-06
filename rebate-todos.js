// Turns the last "Find my rebates" result (storage key `rebates`, written by
// background.js) into a to-do list: one item per thing the user has to do,
// soonest deadline first. Shared by the rebates page and the popup's summary.
// Ticks are kept in storage under `rebateDone` ({ <key>: true }).

import { plural } from "./util.js";

export const day = (ms) => new Date(ms).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const sum = (hits) => hits.reduce((n, h) => n + (Number(h.offer.amount) || 0), 0);
const exactOf = (hits = []) => hits.filter((h) => h.level === "exact");

export function buildTodos(rebates, done = {}) {
  if (!rebates) return [];
  const now = Date.now();
  const todos = [];

  // Checkout 51: upload this week's receipts that have matches.
  for (const x of rebates.c51?.receipts || []) {
    const hits = exactOf(x.hits);
    if (!hits.length || x.deadline <= now) continue;
    todos.push({
      key: `c51:${x.receipt.id}`, app: "Checkout 51", due: x.deadline,
      title: `Upload your ${x.receipt.store} receipt from ${day(Date.parse(x.receipt.at))}`,
      worth: `${money(sum(hits))} cash back`,
      lines: hits.map((h) => `${h.offer.value} · ${h.offer.name}`),
      action: { kind: "c51", receipt: x.receipt, ids: hits.map((h) => h.offer.id), label: "Fill in Checkout 51" },
    });
  }

  // Ibotta: receipts to scan in the app (only needed without a linked card).
  for (const x of rebates.ibottaOff ? [] : rebates.receipts || []) {
    const hits = exactOf(x.hits);
    // "Possible" = right brand and product, but the receipt doesn't show
    // enough (often the size) to be sure. Listed so you can check them.
    const maybe = (x.hits || []).filter((h) => h.level === "possible");
    if ((!hits.length && !maybe.length) || x.deadline <= now) continue;
    todos.push({
      key: `ibotta:${x.receipt.id}`, app: "Ibotta", due: x.deadline,
      title: `Scan your ${x.receipt.store} receipt from ${day(Date.parse(x.receipt.at))} in the Ibotta app`,
      worth: hits.length ? `${money(sum(hits))} cash back${maybe.length ? ` (+${money(sum(maybe))} maybe)` : ""}` : `up to ${money(sum(maybe))} cash back`,
      lines: [
        ...hits.map((h) => `${h.offer.value} · ${h.offer.name}`),
        ...maybe.map((h) => `Maybe ${h.offer.value} · ${h.offer.name} (check the size in the app)`),
      ],
      how: `On your phone, in the Ibotta app: tap Redeem, pick ${x.receipt.store}, and scan the receipt. These offers are already on your Ibotta list.`,
      note: "Skip this if your store card is linked in Ibotta: it pays on its own.",
    });
  }

  // Fetch: one item for every receipt still inside its 14-day window.
  const fetchOpen = (rebates.fetch || []).filter((r) => r.deadline > now);
  if (fetchOpen.length) {
    const left = fetchOpen.filter((r) => !done[`fetch:${r.id}`]);
    const n = left.length || fetchOpen.length;
    todos.push({
      key: "fetch", app: "Fetch", due: Math.min(...(left.length ? left : fetchOpen).map((r) => r.deadline)),
      title: `Scan ${plural(n, "receipt")} in the Fetch app`,
      worth: "points on every receipt",
      how: "Phone only (Fetch has no website for receipts): open the Fetch app, tap Snap, and photograph each receipt below.",
      checklist: fetchOpen.map((r) => ({ key: `fetch:${r.id}`, text: `${r.store}, ${day(Date.parse(r.at))} · ${money(r.total)} · by ${day(r.deadline)}` })),
    });
  }

  // coupons.com: print the matching coupons before the next trip.
  const cc = rebates.couponsCom?.usual || [];
  if (cc.length) {
    todos.push({
      key: `cc:${cc.map((m) => m.offer.id).sort().join(",")}`, app: "coupons.com", due: null,
      title: `Print ${plural(cc.length, "coupon")} before you shop`,
      worth: `${money(sum(cc))} off`,
      lines: cc.map((m) => `${m.offer.value} · ${m.offer.name} (you buy ${m.items[0].toLowerCase()})`),
      action: { kind: "cc", ids: cc.map((m) => m.offer.id), label: "Clip them and print" },
    });
  }

  for (const t of todos) {
    t.done = t.checklist ? t.checklist.every((c) => done[c.key]) : !!done[t.key];
  }
  return todos.sort((a, b) => (a.done - b.done) || ((a.due ?? Infinity) - (b.due ?? Infinity)));
}

// One line for the popup: "3 to do · 2 stacks".
export function summary(rebates, done = {}) {
  if (!rebates) return null;
  const open = buildTodos(rebates, done).filter((t) => !t.done).length;
  const stacks = (rebates.stacks || []).filter((s) => s.deals.length > 1).length;
  const deals = (rebates.stacks || []).length;
  return { open, stacks, deals };
}
