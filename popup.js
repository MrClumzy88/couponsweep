import { STORES, storeById, sortStores } from "./stores.js";
import { summary, day } from "./rebate-todos.js";
import { ago, expiryMessage, money, plural, liveMap, saveSettings, watchStorage } from "./util.js";

const mine = document.getElementById("stores");
const more = document.getElementById("more-stores");
const moreBox = document.getElementById("more");
const empty = document.getElementById("empty");
const tpl = document.getElementById("store-row");
const live = document.getElementById("live");
const runAll = document.getElementById("run-all");
const stopBtn = document.getElementById("stop");
const retry = document.getElementById("retry");
const storeFilter = document.getElementById("store-filter");
// Checked stores whose last run stopped on something the user can fix.
const NEEDS_USER = new Set(["login", "blocked", "error", "partial"]);
let retryIds = [];
const daily = document.getElementById("daily");
const dailyHour = document.getElementById("daily-hour");
for (let h = 0; h < 24; h++) {
  // Labels in the user's own clock format ("6 AM" or "06:00").
  const label = new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  dailyHour.append(new Option(label, String(h)));
}
const priorities = ["basket", "fuel", "usual"].map(id => document.getElementById(id));
for (const box of priorities) {
  box.addEventListener("change", () => save({ priorities: { ...settings.priorities, [box.id]: box.checked } }));
}
const notify = document.getElementById("notify");
const month = document.getElementById("month");
const notice = document.getElementById("notice");

// Donation page (GitHub Sponsors, Ko-fi…). The link stays hidden until this
// is set; see ROADMAP.md.
const DONATE_URL = "";
if (DONATE_URL) Object.assign(document.getElementById("donate"), { href: DONATE_URL, hidden: false });
const rows = {}; // store id -> { li, enabled, pin, result, run }
let settings = {};
const save = (patch) => { settings = saveSettings(settings, patch); };

const isMine = (s) => !s.comingSoon && (settings.enabled?.[s.id] || settings.pinned?.[s.id]);

function renderMonth(history = []) {
  const start = new Date();
  start.setDate(1);
  start.setHours(0, 0, 0, 0);
  const runs = history.filter((h) => h.at >= start.getTime());
  const clipped = runs.reduce((n, h) => n + (h.clipped || 0), 0);
  const savings = runs.reduce((n, h) => n + (h.savings || 0), 0);
  month.hidden = !clipped;
  month.textContent = `This month: ${plural(clipped, "coupon")} clipped` +
    (savings >= 1 ? `, ${money(savings)} face value.` : ".");
  month.title = "Estimated value of clipped offers with a known amount. Actual savings depend on redemption.";
}

function render({ results = {}, live: running, history, rebates, rebateDone }) {
  const now = liveMap(running);
  const busy = Object.keys(now).length > 0;
  // "Your stores" are the checked or pinned ones, pinned first, then in the
  // order the user dragged them into.
  const ordered = sortStores(STORES, settings);
  let count = 0;
  for (const s of ordered) {
    const row = rows[s.id];
    if (!row) continue; // Rebate apps (Ibotta) live on the rebates page.
    const pinned = !!settings.pinned?.[s.id];
    const own = isMine(s);
    row.enabled.checked = !!settings.enabled?.[s.id] && !s.comingSoon;
    row.enabled.disabled = !!s.comingSoon;
    row.pin.setAttribute("aria-pressed", String(pinned));
    row.pin.title = pinned ? "Unpin" : "Pin to top";
    row.li.draggable = own;
    (own ? mine : more).append(row.li);
    if (own) count++;

    const r = results[s.id];
    const running = s.id in now;
    row.result.className = `result ${running ? "running" : r?.status || ""}`;
    row.result.textContent = s.comingSoon ? "In development."
      : running ? now[s.id]
      : r ? `${r.message} · ${ago(r.at)}` : "Not run yet.";
    row.run.disabled = busy || !!s.comingSoon || !settings.acknowledged;
  }
  empty.hidden = count > 0;
  if (!count) moreBox.open = true;
  for (const box of priorities) box.checked = !!settings.priorities?.[box.id];
  daily.checked = settings.daily ?? false;
  daily.disabled = !settings.acknowledged;
  notify.checked = settings.notify ?? true;
  notify.disabled = !settings.acknowledged || !settings.daily;
  dailyHour.value = Number.isInteger(settings.dailyHour) ? String(settings.dailyHour) : "";
  dailyHour.disabled = !settings.acknowledged || !settings.daily;
  notice.hidden = !!settings.acknowledged;
  runAll.disabled = busy || !settings.acknowledged || !STORES.some((s) => settings.enabled?.[s.id] && !s.comingSoon && !s.rebate);
  stopBtn.hidden = !busy;
  const stopped = ordered.filter((s) => settings.enabled?.[s.id] && !s.comingSoon && !s.rebate && NEEDS_USER.has(results[s.id]?.status));
  retryIds = stopped.map((s) => s.id);
  retry.hidden = busy || !settings.acknowledged || !stopped.length;
  retry.textContent = stopped.length === 1
    ? `↻ Try ${stopped[0].name} again`
    : `↻ Try the ${stopped.length} stores that stopped again`;
  retry.title = `Sign in or finish any check the store asked for first. ${stopped.map((s) => s.name).join(", ")}`;
  live.hidden = !busy;
  const names = Object.keys(now).map((id) => storeById(id)?.name || id);
  if (busy) live.textContent = `Working on ${names.join(", ")}…`;
  applyStoreFilter();
  renderMonth(history);
  const reminders = ordered.filter(isMine).map(s => {
    const message = expiryMessage(s.name, results[s.id]?.expiring);
    if (!message) return null;
    const link = document.createElement("a");
    Object.assign(link, { href: s.url, target: "_blank", rel: "noopener", textContent: message });
    return link;
  }).filter(Boolean);
  document.getElementById("expiring").replaceChildren(...reminders);
  renderRebatesCard(rebates, rebateDone, now.ibotta);
}

function applyStoreFilter() {
  const query = (storeFilter.value || "").trim().toLowerCase();
  for (const s of STORES) {
    const row = rows[s.id];
    if (!row) continue;
    row.li.hidden = !isMine(s) && !!query && !s.name.toLowerCase().includes(query) && !s.host.toLowerCase().includes(query);
  }
}

// ── Rebates card: a one-line summary and the way into rebates.html ───────
document.getElementById("open-rebates").addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("rebates.html") });
  window.close();
});
function renderRebatesCard(rebates, rebateDone, running) {
  const s = summary(rebates, rebateDone);
  const line = document.getElementById("receipt-savings");
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const data = rebates?.markdowns;
  line.hidden = !data?.covered || rebates.at < start;
  if (!line.hidden) {
    line.textContent = money(data.centsOff / 100) + " below regular prices on " + plural(data.covered, "receipt") + " this month";
    line.title = "Includes sales and other discounts from synced receipts.";
  }
  document.getElementById("rebates-summary").textContent = running ? running
    : !s ? "Find cash back on what you buy"
    : `${s.open ? `${s.open} to do` : "Nothing to do"}${s.deals ? ` · ${plural(s.deals, "deal")} on your usual items` : ""}${s.stacks ? ` · ${s.stacks} with alternatives` : ""}`;
}

// "This receipt": on an Albertsons-family receipt-details page (the click on
// the toolbar button lets CouponSweep picture that tab).
(async () => {
  let tab;
  try { [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); } catch { return; }
  const m = tab?.url?.match(/^https:\/\/([^/]+)\/order-account\/orders\/instore\/([^/]+)\/(receipt-details|email-receipt)/);
  if (!m || !STORES.some((s) => s.adapter === "albertsons" && s.host === m[1])) return;
  const [, host, tx] = m;
  const box = document.getElementById("this-receipt");
  const status = document.getElementById("receipt-status");
  box.hidden = false;
  const say = (t) => { status.hidden = !t; status.textContent = t; };
  const detailsUrl = `https://${host}/order-account/orders/instore/${tx}/receipt-details`;

  document.getElementById("save-receipt").addEventListener("click", async () => {
    if (!tab.url.includes("/receipt-details")) { await chrome.tabs.update(tab.id, { url: detailsUrl }); say("Opened the receipt. Press Save again once it shows."); return; }
    say("Taking the picture…");
    const r = await chrome.runtime.sendMessage({ type: "capture-receipt", tabId: tab.id });
    if (r?.error) return say(r.error);
    const a = Object.assign(document.createElement("a"), { href: r.image, download: `receipt-${(r.date || tx).replace(/[^\w]+/g, "-")}.png` });
    a.click();
    say("Saved to your Downloads folder.");
  });

  document.getElementById("receipt-c51").addEventListener("click", async () => {
    if (!tab.url.includes("/receipt-details")) { await chrome.tabs.update(tab.id, { url: detailsUrl }); say("Opened the receipt. Press the button again once it shows."); return; }
    // Tick this receipt's matches, if Find my rebates found any.
    const { rebates } = await chrome.storage.local.get("rebates");
    const hit = rebates?.c51?.receipts?.find((x) => x.receipt.tx === tx);
    const ids = (hit?.hits || []).filter((h) => h.level === "exact").map((h) => h.offer.id);
    say("Taking the picture…");
    const r = await chrome.runtime.sendMessage({ type: "c51-prepare", tabId: tab.id, tx, host, ids, label: hit ? `${hit.receipt.store}, ${day(Date.parse(hit.receipt.at))}` : "This receipt" });
    say(r?.error || "Opened Checkout 51 with the picture attached.");
  });

  // Albertsons' own "Email receipt" page: the user presses Send (to their own
  // address). Fetch can collect e-receipts from a linked email account.
  document.getElementById("receipt-email").addEventListener("click", () => {
    chrome.tabs.update(tab.id, { url: `https://${host}/order-account/orders/instore/${tx}/email-receipt` });
    say("Press Send on the store's page. In the Fetch app, link that email under eReceipts.");
  });
})();

// ── Drag to reorder "Your stores" ─────────────────────────────────────────
let dragId = null;
function clearDropMarks() {
  mine.querySelectorAll(".drop-before, .drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"));
}
mine.addEventListener("dragstart", (e) => {
  const li = e.target.closest("li");
  if (!li) return;
  dragId = li.dataset.id;
  li.classList.add("dragging");
  e.dataTransfer.effectAllowed = "move";
});
mine.addEventListener("dragend", (e) => {
  e.target.closest("li")?.classList.remove("dragging");
  clearDropMarks();
  dragId = null;
});
mine.addEventListener("dragover", (e) => {
  const li = e.target.closest("li");
  if (!dragId || !li || li.dataset.id === dragId) return;
  e.preventDefault();
  clearDropMarks();
  const after = e.clientY > li.getBoundingClientRect().top + li.offsetHeight / 2;
  li.classList.add(after ? "drop-after" : "drop-before");
});
mine.addEventListener("drop", (e) => {
  const li = e.target.closest("li");
  if (!dragId || !li) return;
  e.preventDefault();
  const after = li.classList.contains("drop-after");
  clearDropMarks();
  // Only the order changes; pinned stores still sort above unpinned ones.
  const ids = [...mine.children].map((el) => el.dataset.id).filter((id) => id !== dragId);
  ids.splice(ids.indexOf(li.dataset.id) + (after ? 1 : 0), 0, dragId);
  save({ order: ids });
});

// ── Rows ─────────────────────────────────────────────────────────────────
for (const s of STORES.filter((s) => !s.rebate)) {
  const li = tpl.content.firstElementChild.cloneNode(true);
  li.dataset.id = s.id;
  const link = li.querySelector(".store-link");
  link.textContent = s.name;
  link.href = s.url;
  link.title = `Open ${s.name} coupons`;
  const row = { li, enabled: li.querySelector(".enabled"), pin: li.querySelector(".pin"), result: li.querySelector(".result"), run: li.querySelector(".run") };
  row.enabled.addEventListener("change", (e) => {
    save({ enabled: { ...settings.enabled, [s.id]: e.target.checked } });
  });
  row.pin.addEventListener("click", () => {
    const pinned = { ...settings.pinned };
    if (pinned[s.id]) delete pinned[s.id];
    else pinned[s.id] = true;
    save({ pinned });
  });
  row.run.addEventListener("click", () => chrome.runtime.sendMessage({ type: "run", store: s.id }));
  rows[s.id] = row;
}
runAll.addEventListener("click", () => chrome.runtime.sendMessage({ type: "run" }));
stopBtn.addEventListener("click", () => chrome.runtime.sendMessage({ type: "stop" }));
retry.addEventListener("click", () => chrome.runtime.sendMessage({ type: "run", stores: retryIds }));
storeFilter.addEventListener("input", applyStoreFilter);
daily.addEventListener("change", () => save({ daily: daily.checked }));
dailyHour.addEventListener("change", () => save({ dailyHour: dailyHour.value === "" ? null : Number(dailyHour.value) }));
notify.addEventListener("change", () => save({ notify: notify.checked }));
document.getElementById("accept").addEventListener("click", () => save({ acknowledged: true }));

// ── "Update available" notice ─────────────────────────────────────────────
// Installs from GitHub don't update themselves, so the popup compares this
// version with the latest release (checked at most every 6 hours). Chrome Web
// Store installs update on their own (Chrome adds update_url to their
// manifest), so they skip the check.
const RELEASES = "https://api.github.com/repos/MrClumzy88/couponsweep/releases/latest";
const newer = (a, b) => {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};
async function checkForUpdate() {
  const { version: installed, update_url } = chrome.runtime.getManifest();
  if (update_url) return;
  let { latestRelease: latest } = await chrome.storage.local.get("latestRelease");
  if (!latest || Date.now() - latest.checkedAt > 6 * 60 * 60 * 1000) {
    try {
      const r = await fetch(RELEASES, { headers: { Accept: "application/vnd.github+json" } });
      if (r.ok) {
        const j = await r.json();
        latest = { version: String(j.tag_name || "").replace(/^v/, ""), url: j.html_url, checkedAt: Date.now() };
        await chrome.storage.local.set({ latestRelease: latest });
      }
    } catch {}
  }
  if (latest?.version && newer(latest.version, installed)) {
    const link = document.getElementById("update");
    link.href = latest.url;
    link.textContent = `Update available: version ${latest.version} (you have ${installed}) →`;
    link.hidden = false;
  }
}
checkForUpdate();

// Between the start and end of a run only the counter changes. Leave the
// store order, focus, monthly total and rebate summary alone during clips.
let previousLive = {};
watchStorage(["settings", "results", "live", "history", "rebates", "rebateDone"], (data, changed) => {
  const now = liveMap(data.live);
  const ids = Object.keys(now);
  const last = previousLive;
  previousLive = now;
  if (changed.length === 1 && changed[0] === "live" &&
      ids.length === Object.keys(last).length && ids.every(id => id in last)) {
    for (const id of ids) {
      if (now[id] === last[id]) continue;
      if (rows[id]) rows[id].result.textContent = now[id];
      if (id === "ibotta") document.getElementById("rebates-summary").textContent = now[id];
    }
    return;
  }
  settings = data.settings || {};
  render(data);
});
