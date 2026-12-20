// Small helpers shared by the background worker and the extension's pages.

export const DAY = 864e5;
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// "$12", "$1.50".
export const money = (n) => `$${n.toFixed(2).replace(/\.00$/, "")}`;

// Based on the store's last scan. Local calendar days avoid DST rounding.
export function expiryMessage(name, offer, now = Date.now()) {
  if (!offer || !Number.isFinite(offer.amount) || !Number.isFinite(offer.end) || offer.end < now) return "";
  const midnight = t => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(offer.end) - midnight(now)) / DAY);
  if (days > 3) return "";
  const when = days === 0 ? "today" : days === 1 ? "tomorrow" : "in " + days + " days";
  return name + " · " + money(offer.amount) + (offer.reward ? " ExtraBucks expire " : " coupon expires ") + when + " if unused.";
}

// "1 coupon", "3 coupons".
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// "just now", "5 min ago", "3 h ago", "4 days ago".
export function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

// Storage key `live`: { storeId: "what it's doing" } for stores running now,
// or null.
export const liveMap = (live) => (live && typeof live === "object" ? live : {});

// Saves settings with `patch` applied and tells the background (which keeps
// the daily alarm in step). Returns the new settings.
export function saveSettings(current, patch) {
  const settings = { ...current, ...patch };
  chrome.storage.local.set({ settings });
  chrome.runtime.sendMessage({ type: "settings-changed" });
  return settings;
}

// Read each watcher's keys once. Storage events already contain the new
// values. Keep changes that arrive during the initial asynchronous read.
export function watchStorage(keys, load) {
  const values = {};
  let ready = false;
  const publish = changed => {
    const snapshot = { ...values };
    // A single-key watcher (receipt history) never needs the previous value.
    if (keys.length === 1) delete values[keys[0]];
    return load(snapshot, changed);
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const changed = keys.filter(key => key in changes);
    if (!changed.length) return;
    for (const key of changed) values[key] = changes[key].newValue;
    if (ready) publish(changed);
  });
  return chrome.storage.local.get(keys).then(initial => {
    for (const key of keys) if (!(key in values)) values[key] = initial[key];
    ready = true;
    return publish(keys);
  });
}
