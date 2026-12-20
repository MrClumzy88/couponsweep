// Matches what you bought (store receipts) to rebate offers: Ibotta and
// Checkout 51 by product name (matchItem), coupons.com printables by barcode,
// then "stacks" of every deal on one product. Pure functions: background.js
// fetches the offers and saves the results.
//
// Ibotta pays only for the products an offer lists, so a brand match isn't
// enough: "Oikos Triple Zero Greek Yogurt" covers four flavours in 4-count
// packs, not the plain 32 oz tub. Each offer's `terms` usually lists what's
// included ("• Vanilla, 4 ct"); `description` may limit the size ("32 oz
// only", "7 oz or larger"). An item is:
//   exact    the product, variety and size are all on the offer's list,
//   possible the product matches but the variety or size can't be confirmed
//            (shown for the user to check, never added automatically).
// Receipt names are short and shouty ("DANNON OIKOS TRIPLE ZERO PLAIN TUB
// 32OZ", "CHOC CHP"), so words match loosely: known abbreviations expand,
// plurals fold, and a word matches another that starts with it ("choc" →
// "chocolate"), which works as a wildcard.

const ABBREV = {
  choc: "chocolate", chp: "chip", chps: "chip", chkn: "chicken", chk: "chicken", bnls: "boneless",
  sknls: "skinless", org: "organic", orgnc: "organic", ygrt: "yogurt", yog: "yogurt", grk: "greek",
  van: "vanilla", strw: "strawberry", straw: "strawberry", bluebry: "blueberry", rasp: "raspberry",
  pnt: "peanut", pb: "peanut butter", btr: "butter", bttr: "butter", chs: "cheese", chz: "cheese",
  shrd: "shredded", shred: "shredded", mozz: "mozzarella", ched: "cheddar", parm: "parmesan",
  crm: "cream", wht: "white", whl: "whole", wb: "whole bean", grnd: "ground", gr: "ground",
  bf: "beef", trky: "turkey", tky: "turkey", sauc: "sauce", ssnng: "seasoning", ssn: "seasoning",
  mix: "mix", veg: "vegetable", vgtbl: "vegetable", frz: "frozen", frzn: "frozen", ref: "refrigerated",
  bev: "beverage", drnk: "drink", jce: "juice", wtr: "water", spklg: "sparkling", sprklng: "sparkling",
  crckr: "cracker", ckie: "cookie", ckies: "cookie", cerl: "cereal", tort: "tortilla", torts: "tortilla",
  bkd: "baked", unswt: "unsweetened", swt: "sweet", lt: "light", lite: "light", ff: "fat free",
  rf: "reduced fat", lf: "low fat", ls: "low sodium", gf: "gluten free", dz: "dozen",
  mr: "mister", tp: "toilet paper", pt: "paper towel", det: "detergent", dtrgnt: "detergent",
  orig: "original", nat: "natural", inst: "instant", almd: "almond", alm: "almond", cinn: "cinnamon",
  carml: "caramel", hny: "honey", lem: "lemon", swss: "swiss", amer: "american", ital: "italian",
  mex: "mexican", rst: "roast", rstd: "roasted", slcd: "sliced", slc: "slice", dcd: "dice",
  crshd: "crushed", strwbry: "strawberry",
  dannon: "dannon", oikos: "oikos",
};

// Words that say nothing about which product it is.
const NOISE = new Set([
  "the", "and", "with", "for", "any", "only", "see", "offer", "details", "select", "selected",
  "variety", "varieties", "size", "sizes", "product", "products", "item", "items", "pack", "pk",
  "count", "ct", "oz", "fl", "lb", "lbs", "g", "ml", "each", "ea", "new", "tub", "btl", "bottle",
  "box", "bag", "can", "jar", "multi", "billing", "family", "value", "single", "serve", "cup",
  "includes", "following", "valid", "purchase", "excludes", "or", "larger", "smaller", "of",
]);

// Store brands never have manufacturer rebates; the name alone tells you.
const STORE_BRANDS = /^(signature|lucerne|o organics|open nature|overjoyed|waterfront bistro|value corner|primo taglio|ready meals|kroger|simple truth|private selection|great value|market pantry|good & gather|h-e-b|hill country fare|member's mark|kirkland|wellsley farms)\b/i;

const singular = (w) => (w.length > 4 && /ies$/.test(w) ? w.slice(0, -3) + "y"
  : w.length > 4 && /(ches|shes|sses|xes|oes)$/.test(w) ? w.slice(0, -2)
  : w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w);

export function words(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[®™'’]/g, "")
    .replace(/&/g, " and ")
    .replace(/(\d)([a-z])/g, "$1 $2") // "32oz" → "32 oz"
    .split(/[^a-z0-9.%]+/)
    .flatMap((w) => (ABBREV[w] || w).split(" "))
    .map(singular)
    .filter((w) => w && !/^[\d.%]+$/.test(w) && !NOISE.has(w));
}

// One word matches another when one is a receipt truncation of the other (at
// least 4 letters), excluding full words that are prefixes of unrelated foods
// ("grape" vs "grapefruit", "butter" vs "buttermilk", "pro" vs "protein").
const DISTINCT_WORDS = new Set([
  "grape", "butter", "corn", "pea", "pro", "black", "blue", "pine", "apple", "milk", "cream",
  "sweet", "short", "sour", "bread", "oat", "egg", "ham", "hot", "pork", "sun", "coco", "car",
  "man", "bar", "ice", "tea", "nut", "red", "green", "white", "gold", "sea", "pop", "pan",
  "pot", "fig", "jam", "pie", "bun", "roll", "sub", "dip", "soy", "rye", "raw", "dry", "lime",
]);
const wordMatch = (a, b) => {
  if (a === b) return true;
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  return short.length >= 4 && !DISTINCT_WORDS.has(short) && long.startsWith(short);
};
const has = (pool, w) => pool.some((p) => wordMatch(p, w));

// Sizes: "32oz", "1.5 OZ", "8CT", "12 ct", "64 fl oz", "2 lb".
// Fluid ounces count as ounces: receipts rarely say which.
const UNIT = { oz: "oz", ounce: "oz", floz: "oz", fz: "oz", ct: "ct", count: "ct", pk: "ct", pack: "ct", lb: "lb", g: "g", gram: "g", grams: "g", ml: "ml", l: "l" };
export function sizes(text) {
  const out = [];
  for (const m of String(text || "").toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*(fl\.?\s*oz|floz|fz|oz|ounce|ct|count|pk|pack|lb|grams?|g|ml|l)\b/g)) {
    const u = m[2].replace(/[.\s]/g, "");
    out.push({ n: Number(m[1]), unit: UNIT[u] || u });
  }
  return out;
}
const sameSize = (a, b) => a.unit === b.unit && Math.abs(a.n - b.n) <= Math.max(0.05 * b.n, 0.1);

// What the offer's terms list: "• Vanilla, 4 ct" → { words: ["vanilla"], size: {4 ct} }.
function variants(offer) {
  return String(offer.terms || "")
    .split(/\r?\n/)
    .filter((l) => /^\s*[•\-*]/.test(l))
    .map((l) => {
      const text = l.replace(/^\s*[•\-*]\s*/, "");
      return { text, words: words(text.replace(/,.*$/, "")), size: sizes(text)[0] || null };
    });
}

// Category words receipts often leave out ("McCormick Garlic Powder", not
// "McCormick Spices or Seasonings Garlic Powder"). Any other word in the
// offer's name is a product line ("Pro", "Triple Zero") and must be there.
const CATEGORY = new Set([
  "spice", "seasoning", "yogurt", "greek", "cheese", "milk", "cereal", "bar", "juice", "sauce",
  "snack", "drink", "beverage", "cracker", "cookie", "chip", "candy", "chocolate", "coffee",
  "creamer", "bread", "dressing", "soup", "broth", "frozen", "ice", "cream", "pasta", "rice",
  "food", "treat", "water", "tea", "dip", "spread", "mix", "meal", "dinner", "entree",
  // Describing words, not product lines.
  "probiotic", "organic", "natural", "original", "classic", "premium", "product", "lotion",
]);

// Size limits: "32 oz only", "7 oz or larger", "12 ct only", in the short
// description or the first line of the terms ("…select varieties, 32 oz only.").
function sizeRule(offer) {
  const first = String(offer.terms || "").split(/\r?\n/)[0];
  // "Excludes travel sizes and products under 3oz" isn't a size limit.
  const d = `${offer.description || ""} ${/\bonly\b|or larger|or more|or smaller|or less/i.test(first) ? first : ""}`
    .toLowerCase().replace(/\bexclud[^.]*\.?/g, "");
  const s = sizes(d)[0];
  if (!s) return null;
  if (/or larger|or more|\+/.test(d)) return (x) => x.unit === s.unit && x.n >= s.n * 0.98;
  if (/or smaller|or less/.test(d)) return (x) => x.unit === s.unit && x.n <= s.n * 1.02;
  const all = sizes(d);
  return (x) => all.some((y) => sameSize(x, y));
}

const itemCache = new WeakMap();
function prepItem(item) {
  if (item && typeof item === "object" && itemCache.has(item)) return itemCache.get(item);
  const name = String(item?.name || "");
  const data = {
    name,
    itemWords: words(name),
    itemSizes: sizes(name),
    isStoreBrand: STORE_BRANDS.test(name),
  };
  if (item && typeof item === "object") itemCache.set(item, data);
  return data;
}

const offerCache = new WeakMap();
function prepOffer(offer) {
  if (offer && typeof offer === "object" && offerCache.has(offer)) return offerCache.get(offer);
  let core = words(offer?.name);
  if (offer?.anyBrand) core = core.filter((w) => !["any", "brand"].includes(w));
  const data = {
    core,
    list: variants(offer),
    rule: sizeRule(offer),
  };
  if (offer && typeof offer === "object") offerCache.set(offer, data);
  return data;
}

// Does `item` (a receipt line { name }) match `offer`? Returns null, or
// { level: "exact" | "possible", why }.
export function matchItem(item, offer) {
  const { name, itemWords, itemSizes, isStoreBrand } = prepItem(item);
  if (!name || /item name not found/i.test(name)) return null;
  if (offer.anyItem) return null; // "Any receipt" style offers are handled per receipt.

  // The product the offer is about. "Any Brand Turkey Roast" drops the brand.
  const { core, list, rule } = prepOffer(offer);
  if (!core.length) return null;
  if (isStoreBrand && !offer.anyBrand) return null;

  // The brand (first word) must be there, and most of the rest of the name.
  const brand = core[0];
  if (!offer.anyBrand && !has(itemWords, brand)) return null;
  const itemSize = itemSizes[0] || null;

  // Brand plus a listed product ("McCormick" + "Garlic Powder, 3.12 oz") is
  // enough when the only words missing are category words like "Spices".
  const sizeFits = (v) => (v.size ? itemSize && sameSize(itemSize, v.size) : !rule || (itemSize && rule(itemSize)));
  const rest = core.slice(offer.anyBrand ? 0 : 1);
  const lineOk = rest.every((w) => has(itemWords, w) || CATEGORY.has(w));
  if (!lineOk) return null;
  if (!offer.anyBrand) {
    for (const v of list) {
      if (v.words.length && v.words.every((w) => has(itemWords, w)) && sizeFits(v)) {
        return { level: "exact", why: `Listed: ${v.text}${!v.size && rule ? ` (${String(offer.terms).match(/[\d.]+\s*(?:fl\.?\s*)?oz[^.,\n]*/i)?.[0] || "size fits"})` : ""}` };
      }
    }
  }

  // Otherwise most of the product name must be there. Receipts often drop
  // the category ("Greek Yogurt"), so half is enough.
  const hits = rest.filter((w) => has(itemWords, w)).length;
  if (rest.length && hits < Math.max(1, Math.ceil(rest.length / 2))) return null;

  if (list.length) {
    for (const v of list) {
      const flavourOk = v.words.every((w) => has(itemWords, w) || has(core, w));
      if (flavourOk && sizeFits(v)) return { level: "exact", why: `Listed: ${v.text}` };
    }
    return { level: "possible", why: `Not sure your ${itemSize ? `${itemSize.n} ${itemSize.unit} ` : ""}item is on the list: ${list.map((v) => v.text).join("; ")}` };
  }
  if (rule) {
    if (itemSize && rule(itemSize)) return { level: "exact", why: `Size fits: ${offer.description}` };
    return { level: "possible", why: `Check the size: ${offer.description}` };
  }
  if (/select (varieties|sizes)/i.test(offer.terms || "")) return { level: "possible", why: "Offer is for select varieties or sizes; check the details." };
  return { level: "exact", why: offer.description && !/see offer details/i.test(offer.description) ? offer.description : "Any variety" };
}

// One offer against a list of receipt lines: null, or the match to show (the
// last exact one, else the first), every line that matched and how many
// units those lines add up to.
function matchOffer(items, offer) {
  const names = [];
  let best = null;
  let qty = 0;
  for (const it of items) {
    const m = matchItem(it, offer);
    if (!m) continue;
    names.push(it.name);
    qty += it.qty >= 1 ? Math.round(it.qty) : 1;
    if (!best || m.level === "exact") best = m;
  }
  return best && { level: best.level, why: best.why, items: names, qty };
}

// Things you buy often (or bought lately): one entry per product, newest first.
export function usualItems(receipts, { since = 120, minTimes = 2, recentDays = 14 } = {}) {
  const now = Date.now();
  const byKey = new Map();
  for (const r of receipts) {
    const at = Date.parse(r.at);
    if (!(now - at <= since * 864e5)) continue;
    for (const it of r.items || []) {
      if (!it.name || /item name not found/i.test(it.name)) continue;
      const key = it.upc || words(it.name).join(" ");
      const e = byKey.get(key) || { name: it.name, upc: it.upc, times: 0, last: 0, banners: new Set() };
      e.times++;
      e.last = Math.max(e.last, at);
      e.banners.add(r.banner);
      byKey.set(key, e);
    }
  }
  return [...byKey.values()]
    .filter((e) => e.times >= minTimes || now - e.last <= recentDays * 864e5)
    .sort((a, b) => b.last - a.last)
    .map((e) => ({ ...e, banners: [...e.banners] }));
}

const live = (o, at = Date.now()) => !o.expiration || Date.parse(o.expiration) > at;

// Rank only. A text overlap may move a coupon up, never prove eligibility.
// Use distinct trips, not two identical receipt lines from a single trip.
export function priorityOrder(labels, prefs, receipts, kroger, now = Date.now()) {
  const seen = new Map();
  const repeat = new Map();
  if (prefs.usual) for (const receipt of receipts) {
    const age = now - Date.parse(receipt.at);
    if (!(age >= 0 && age <= 120 * 864e5)) continue;
    for (const item of receipt.items || []) {
      const tokens = [...new Set(words(item.name).filter(w => w.length >= 3))].slice(0, 6);
      if (tokens.length < 2 || /item name not found/i.test(item.name)) continue;
      const key = item.upc || tokens.join(" ");
      if (seen.has(key) && seen.get(key) !== receipt.id) repeat.set(key, tokens);
      seen.set(key, receipt.id);
    }
  }
  const products = [...repeat.values()];
  const tier = text => {
    if (prefs.fuel && kroger && /\b(?:[2-9]\s*[x×]|double|triple|quadruple)\s+(?:the\s+)?fuel\s+points?\b/i.test(text)) return 2;
    if (prefs.basket && (/\b(?:entire|total|whole|your next|your grocery|your|grocery)\s+(?:basket|purchase|order|trip|shopping trip|grocery purchase)\b/i.test(text)
      || /^\s*(?:save\s+)?\$\d+(?:\.\d{1,2})?\s+off\s+(?:a\s+|your\s+)?\$\d+(?:\.\d{1,2})?\+?\s*(?:purchase|order|trip|basket|$)/i.test(text)
      || /^(?:save\s+\$\d+(?:\.\d+)?\s+when\s+you\s+spend\s+\$\d+(?:\.\d+)?|spend\s+\$\d+(?:\.\d+)?\+?[\s,]+(?:get|save|earn)\s+\$\d+(?:\.\d+)?(?:\s+(?:back|off))?)[.!]?\s*$/i.test(text)
      || /\b(?:get|receive)\s+(?:a|one|1)\s+free\b/i.test(text) && !/\bbuy\b/i.test(text)
      || /^free\s+(?!shipping|delivery|when|with)/i.test(text))) return 2;
    if (products.length) {
      const terms = new Set(words(text));
      if (products.some(p => terms.has(p[0]) && p.slice(1).some(t => terms.has(t)))) return 1;
    }
    return 0;
  };
  // Input already sorted by face value. Stable sort breaks ties in that order.
  return labels.map((label, i) => ({ i, tier: tier(label) }))
    .sort((a, b) => b.tier - a.tier).map(x => x.i);
}

// Offers worth adding before you shop, for the things you usually buy.
export function matchUsual(items, offers) {
  const out = [];
  for (const o of offers.filter((o) => live(o))) {
    const m = matchOffer(items, o);
    if (m) out.push({ offer: o, level: m.level, why: m.why, items: m.items });
  }
  return out.sort((a, b) => (a.level === b.level ? (b.offer.amount || 0) - (a.offer.amount || 0) : a.level === "exact" ? -1 : 1));
}

// Receipts still young enough to scan into Ibotta (7 days), with the offers
// each one can claim. Offers added after the trip only pay through a receipt
// scan in the Ibotta app, not a linked card.
export const SCAN_DAYS = 7;
export function matchReceipts(receipts, offersFor, now = Date.now()) {
  const out = [];
  for (const r of receipts) {
    const at = Date.parse(r.at);
    const deadline = at + SCAN_DAYS * 864e5;
    if (!(deadline > now)) continue;
    const offers = offersFor(r.banner) || [];
    const hits = [];
    for (const o of offers.filter((o) => live(o, at))) {
      if (o.anyItem && /receipt/i.test(o.name)) { hits.push({ offer: o, level: "exact", why: "Any grocery receipt", items: [] }); continue; }
      const m = matchOffer(r.items || [], o);
      if (m) hits.push({ offer: o, level: m.level, why: m.why, items: m.items });
    }
    if (hits.length) out.push({ receipt: { id: r.id, at: r.at, store: r.store, banner: r.banner, total: r.total }, deadline, hits });
  }
  return out.sort((a, b) => a.deadline - b.deadline);
}

// ── Checkout 51 ───────────────────────────────────────────────────────────
// This week's offers (checkout51.js toMatcherOffers) against this week's
// receipts and the things you usually buy. Offers tied to particular chains,
// and "Buy 2" offers short of the count, are only "possible". One Checkout 51
// offer can become several matcher offers with the same id; their hits merge.
// `week` is c51Week(); `hostOf(banner)` gives the store site for the receipt
// picture.
export function matchC51(receipts, offers, { items = usualItems(receipts), week, hostOf = () => undefined }) {
  const limit = (h, qty) => {
    if (h.offer.storeLimited) return { ...h, level: "possible", why: `Only at select stores${h.offer.storeText ? ` (${h.offer.storeText})` : ""}. ${h.why}` };
    if (qty != null && qty < h.offer.units) return { ...h, level: "possible", why: `Needs ${h.offer.units} on one receipt; you bought ${qty}. ${h.why}` };
    return h;
  };
  const merge = (hits) => {
    const byId = new Map();
    for (const h of hits) {
      const prev = byId.get(h.offer.id);
      if (!prev || (prev.level !== "exact" && h.level === "exact")) byId.set(h.offer.id, { ...h, items: [...new Set([...(prev?.items || []), ...h.items])] });
    }
    return [...byId.values()].map((h) => ({ ...h, offer: { id: h.offer.id, name: h.offer.name, value: h.offer.value, amount: h.offer.amount, url: "https://www.checkout51.com/account/offers" } }));
  };

  const out = [];
  for (const r of receipts.filter((r) => Date.parse(r.at) >= week.start)) {
    const hits = [];
    for (const o of offers) {
      const m = matchOffer(r.items || [], o);
      if (m) hits.push(limit({ offer: o, level: m.level, why: m.why, items: m.items }, m.qty));
    }
    const merged = merge(hits);
    if (merged.length) out.push({ receipt: { id: r.id, tx: r.tx, at: r.at, store: r.store, banner: r.banner, host: hostOf(r.banner), total: r.total }, deadline: week.end, hits: merged });
  }
  return { weekEnd: week.end, receipts: out, usual: merge(matchUsual(items, offers).map((m) => limit(m))) };
}

// ── coupons.com printables ────────────────────────────────────────────────
// Normalize padding. Only drop a trailing digit when the longer code has
// a valid GTIN check digit. Two different same-length UPCs cannot match
// just because all but their last digit agree.
function barcode(value) {
  const s = String(value ?? "").trim();
  return /^\d{6,14}$/.test(s) ? s.replace(/^0+/, "") : "";
}
function barcodeIndex(values) {
  const exact = new Set(values.map(barcode).filter(Boolean));
  const body = s => {
    if (s.length < 7) return "";
    const sum = [...s].reverse().reduce((n, d, i) => n + Number(d) * (i % 2 ? 3 : 1), 0);
    return sum % 10 === 0 ? s.slice(0, -1) : "";
  };
  const withoutCheck = new Set([...exact].map(body).filter(Boolean));
  return value => {
    const s = barcode(value);
    return !!s && (exact.has(s) || withoutCheck.has(s) || exact.has(body(s)));
  };
}

// Printable coupons for things you usually buy, matched by barcode only: a
// coupon's own product list is the final word.
export function matchCouponsCom(offers, items) {
  const out = [];
  for (const o of offers.filter((o) => !o.expiration || Date.parse(o.expiration) > Date.now())) {
    const matches = barcodeIndex(o.upcs || []);
    const hit = items.filter(it => matches(it.upc));
    if (hit.length) {
      out.push({
        level: "exact",
        why: `Barcode on the coupon's product list${o.required > 1 ? `; buy ${o.required}` : ""}`,
        items: hit.map((it) => it.name), upcs: hit.map(it => it.upc),
        offer: { id: o.id, name: o.name, value: `$${(o.cents / 100).toFixed(2)} off (print)`, amount: o.cents / 100, url: "https://www.coupons.com/printable" },
      });
    }
  }
  return out.sort((a, b) => b.offer.amount - a.offer.amount);
}

// Reduce a clipping run to matching receipt barcodes and known discounts.
// A snapshot is informational and only relevant until the next day.
export function digitalMatches(offers, items, now = Date.now()) {
  const best = new Map();
  for (const o of offers) {
    if (!Number.isFinite(o?.amount) || o.amount <= 0 || o.amount >= 100 || !Array.isArray(o.upcs)) continue;
    const until = Math.min(now + 864e5, o.until ?? Infinity);
    if (!(until > now)) continue;
    const matches = barcodeIndex(o.upcs.slice(0, 200));
    for (const item of items) {
      if (matches(item.upc) && (best.get(item.upc)?.amount || 0) < o.amount) {
        best.set(item.upc, { upc: item.upc, amount: o.amount, until });
      }
    }
  }
  return [...best.values()];
}

// ── Stacks ────────────────────────────────────────────────────────────────
// Every deal that applies to one product you buy, across the store's coupons,
// coupons.com, Checkout 51 and Ibotta (exact matches only). `sources` is
// { name: [matches] }.
export function buildStacks(items, sources) {
  const stacks = [];
  for (const it of items) {
    const deals = [];
    for (const [source, list] of Object.entries(sources)) {
      // One deal per app: the same Ibotta offer shows up under each store
      // (Albertsons, Tom Thumb…), and an app pays once per item anyway.
      let best = null;
      for (const m of list || []) {
        if (m.level === "exact" && (m.upcs ? m.upcs.includes(it.upc) : m.items?.includes(it.name)) && (!best || (m.offer.amount || 0) > best.amount)) {
          best = { source, store: m.store, name: m.offer.name, value: m.offer.value, amount: m.offer.amount || 0, url: m.offer.url };
        }
      }
      if (best) deals.push(best);
    }
    if (deals.length) stacks.push({ item: it.name, deals, best: Math.max(...deals.map(d => d.amount)) });
  }
  return stacks.sort((a, b) => b.deals.length - a.deals.length || b.best - a.best);
}

// Receipt prices include store sales. They can't tell us which extension
// action, if any, produced a discount. Skip missing prices and legacy zeros.
export function receiptInsights(receipts, now = Date.now()) {
  const month = new Date(now);
  month.setDate(1);
  month.setHours(0, 0, 0, 0);
  const products = new Map();
  let centsOff = 0, covered = 0;
  for (const receipt of receipts) {
    const at = Date.parse(receipt.at);
    if (!(at <= now && now - at <= 120 * 864e5)) continue;
    let comparable = false;
    for (const item of receipt.items || []) {
      if (!Number.isFinite(item.price) || item.price < 0 || !(Number(item.qty) > 0)) continue;
      const cents = Math.round(item.price * 100);
      if (at >= month && Number.isFinite(item.regular) && item.regular > 0) {
        centsOff += Math.max(0, Math.round(item.regular * 100) - cents);
        comparable = true;
      }
      if (!item.name || !barcode(item.upc) || (!cents && !item.regular)) continue;
      const key = barcode(item.upc);
      if (!products.has(key)) products.set(key, new Map());
      const trips = products.get(key);
      const trip = trips.get(receipt.id) || { name: item.name, qty: 0, cents: 0, at, store: receipt.store };
      trip.qty += Number(item.qty);
      trip.cents += cents;
      trips.set(receipt.id, trip);
    }
    if (comparable) covered++;
  }
  const rows = [];
  for (const trips of products.values()) {
    if (trips.size < 2) continue;
    const prices = [...trips.values()].sort((a, b) => b.at - a.at)
      .map(t => ({ ...t, unit: Math.round(t.cents / t.qty) / 100 }));
    const latest = prices[0];
    const low = prices.reduce((a, b) => a.unit <= b.unit ? a : b);
    rows.push({ name: latest.name, latest, low, count: prices.length });
  }
  return { centsOff, covered, rows: rows.sort((a, b) => b.latest.at - a.latest.at || a.name.localeCompare(b.name)) };
}

// ── Fetch ─────────────────────────────────────────────────────────────────
// Fetch pays points on any receipt scanned in its app within 14 days, so
// this just lists the ones still in time, newest first.
const FETCH_DAYS = 14;
export const fetchList = (receipts) => receipts
  .filter((r) => Date.now() - Date.parse(r.at) < FETCH_DAYS * 864e5)
  .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  .map((r) => ({ id: r.id, at: r.at, store: r.store, total: r.total, items: r.items?.length || 0, deadline: Date.parse(r.at) + FETCH_DAYS * 864e5 }));
