// Page-world runner shared by every store adapter.
//
// An adapter is { id, name, isCouponPage(), run(ctx) }. `run` lists the
// store's offers through the site's own API, clips the unclipped ones with
// ctx.clip(), and returns nothing; the runner keeps the counts. Adapters
// throw ctx.fail("login" | "blocked" | "error", message) to stop early.
// When an adapter knows what an offer is worth, it passes the dollar amount
// to ctx.clip() (ctx.dollarsOff() reads it from offer text); the runner adds
// up the clipped ones for the popup's savings total.

(() => {
  if (window.__gbc) return;

  const between = (min, max) => min + Math.random() * (max - min);

  // The dollar amount an offer takes off, from its text ("$1.50 off",
  // "Save $2", "$5 ExtraBucks", "Get $3 Walmart Cash"), or 0 when there isn't
  // a clear one: percent offers, prices on their own and anything odd count
  // for nothing. This estimates face value only. Reads top-level
  // string fields.
  const OFF = [
    /\$\s?(\d{1,3}(?:\.\d{1,2})?)\s*(?:off|extrabucks|(?:in\s+)?walmart cash)\b/i,
    /\b(?:get|earn)\s+\$\s?(\d{1,3}(?:\.\d{1,2})?)\s+(?:back|(?:in\s+)?walgreens cash)\b/i,
    /\bsave\s+\$\s?(\d{1,3}(?:\.\d{1,2})?)/i,
  ];
  function dollarsOff(...sources) {
    const texts = sources.flatMap((s) =>
      typeof s === "string" ? [s] : s && typeof s === "object" ? Object.values(s).filter((v) => typeof v === "string") : []);
    for (const re of OFF) {
      for (const t of texts) {
        const v = Number(t.match(re)?.[1]);
        if (v > 0 && v < 100) return v;
      }
    }
    for (const text of texts) {
      const cents = text.match(/\b(?:save\s+(\d{1,2})\s*¢|(\d{1,2})\s*¢\s*off\b)/i);
      if (cents) return Number(cents[1] || cents[2]) / 100;
    }
    return 0;
  }

  // Chrome throttles timers in background tabs (to about once a minute after
  // five minutes hidden), which would stall the daily run in its background
  // tab. So pauses are timed by the extension's service worker via the bridge;
  // the local timer is only a fallback for when the bridge doesn't answer.
  let sleepSeq = 0;
  const wakers = new Map();
  window.addEventListener("gbc:wake", (e) => wakers.get(Number(e.detail))?.());
  function sleep(ms) {
    return new Promise((resolve) => {
      const id = ++sleepSeq;
      const finish = () => { if (wakers.delete(id)) resolve(); };
      wakers.set(id, finish);
      emit("gbc:sleep", { id, ms });
      setTimeout(finish, ms);
    });
  }

  class StopRun extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }

  let adapter = null;
  let running = false;
  let stopRequested = false;

  function requestStop() {
    stopRequested = true;
    for (const w of [...wakers.values()]) w();
    wakers.clear();
  }

  function emit(type, data) {
    window.dispatchEvent(new CustomEvent(type, { detail: JSON.stringify(data) }));
  }

  // ── On-page panel ──────────────────────────────────────────────────────
  let panel = null;
  function showPanel() {
    if (panel) return panel;
    panel = document.createElement("div");
    panel.id = "gbc-panel";
    panel.style.cssText =
      "position:fixed;right:16px;bottom:16px;z-index:2147483647;width:280px;" +
      "background:#1d2430;color:#eef2f6;border-radius:12px;padding:14px 16px;" +
      "font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;" +
      "box-shadow:0 10px 30px rgba(0,0,0,.35)";
    const title = document.createElement("div");
    title.style.cssText = "font-weight:600;margin-bottom:6px";
    title.textContent = `CouponSweep · ${adapter.name}`;
    const msg = document.createElement("div");
    msg.dataset.role = "msg";
    const bar = document.createElement("div");
    bar.style.cssText = "height:6px;background:#334155;border-radius:3px;margin:10px 0;overflow:hidden";
    const fill = document.createElement("div");
    fill.dataset.role = "fill";
    fill.style.cssText = "height:100%;width:0;background:#22c55e;transition:width .2s";
    bar.append(fill);
    const btn = document.createElement("button");
    btn.dataset.role = "btn";
    btn.textContent = "Stop";
    btn.style.cssText =
      "background:#475569;color:#fff;border:0;border-radius:6px;padding:5px 12px;cursor:pointer;font:inherit";
    btn.onclick = () => {
      if (running) requestStop();
      else { panel.remove(); panel = null; }
    };
    const note = document.createElement("div");
    note.style.cssText = "margin-top:10px;font-size:12px;color:#94a3b8";
    note.textContent = adapter.note || "Unofficial; not affiliated with any store. Automated clipping may go against the store's terms. Use at your own risk.";
    if (adapter.risky) note.style.cssText += ";color:#fde68a;font-weight:600";
    panel.append(title, msg, bar, btn, note);
    document.body.append(panel);
    return panel;
  }
  // A clean finish needs nothing from the user, so the panel marks itself done
  // and fades out (hovering keeps it). Anything else stays until closed.
  function autoDismiss() {
    const p = panel;
    p.firstElementChild.textContent = `✓ ${p.firstElementChild.textContent}`;
    p.style.transition = "opacity .6s";
    let hovered = false;
    p.addEventListener("mouseenter", () => { hovered = true; p.style.opacity = "1"; });
    p.addEventListener("mouseleave", () => { hovered = false; fade(); });
    const fade = () => setTimeout(() => {
      if (hovered || panel !== p) return;
      p.style.opacity = "0";
      setTimeout(() => { if (!hovered && panel === p) { p.remove(); panel = null; } }, 700);
    }, 8000);
    fade();
  }

  function setPanel(text, fraction) {
    const p = showPanel();
    p.querySelector('[data-role="msg"]').textContent = text;
    if (fraction != null) p.querySelector('[data-role="fill"]').style.width = `${Math.round(fraction * 100)}%`;
  }

  // ── Floating "Clip all" button on coupon pages ─────────────────────────
  function syncFab() {
    const want = adapter && !running && !panel && adapter.isCouponPage();
    let fab = document.getElementById("gbc-fab");
    if (!want) { fab?.remove(); return; }
    if (fab) return;
    fab = document.createElement("button");
    fab.id = "gbc-fab";
    fab.textContent = "✂ Clip all coupons";
    fab.style.cssText =
      "position:fixed;right:16px;bottom:16px;z-index:2147483647;background:#16a34a;color:#fff;" +
      "border:0;border-radius:999px;padding:12px 18px;cursor:pointer;" +
      "font:600 15px system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.3)";
    fab.onclick = () => {
      // Nothing runs until the user has accepted the notice in the popup
      // (content/bridge.js mirrors that flag onto the page).
      const ack = document.documentElement.dataset.gbcAck === "1";
      // Risky stores (Ibotta) also need their own warning accepted in the popup.
      const riskOk = !adapter.risky || document.documentElement.dataset.gbcRisk?.split(",").includes(adapter.id);
      if (ack && riskOk) return run({ auto: false });
      setPanel(ack
        ? `Open the CouponSweep button in Chrome's toolbar, find ${adapter.name} and read its warning there first.`
        : "Open the CouponSweep button in Chrome's toolbar and read the notice there first.");
      panel.querySelector('[data-role="btn"]').textContent = "Close";
      syncFab();
    };
    document.body.append(fab);
  }

  // ── Run ────────────────────────────────────────────────────────────────
  async function run({ auto, opts = {} }) {
    if (running || !adapter) return;
    running = true;
    // A previous run can still have a fade timer or a Close button.
    panel?.remove();
    panel = null;
    stopRequested = false;
    document.getElementById("gbc-fab")?.remove();

    const result = { store: adapter.id, status: "ok", total: 0, already: 0, clipped: 0, failed: 0, savings: 0, message: "", auto };
    const report = (text) => {
      const todo = result.total - result.already;
      const done = result.clipped + result.failed;
      setPanel(text, todo > 0 ? done / todo : null);
      emit("gbc:progress", { ...result, text });
    };

    const digital = [];
    const ctx = {
      opts, // Per-run settings from the background (Ibotta's mode and offer ids).
      // Only confirmed offers and explicit product barcodes. No account
      // fields, IDs, raw offer objects or receipt information cross here.
      savedOffer(o, amount = dollarsOff(o)) {
        if (!opts.compare || !(amount > 0 && amount < 100) || digital.length >= 500) return;
        const codes = o.upcs ?? o.upcList ?? o.productUpcs ?? o.upc;
        if (!codes) return;
        const upcs = (Array.isArray(codes) ? codes : [codes]).slice(0, 200)
          .map(v => String(v?.upc ?? v)).filter(v => /^\d{6,14}$/.test(v));
        if (!upcs.length) return;
        const expiration = o.expirationDate ?? o.expiration ?? o.endDate;
        if (expiration && !(Date.parse(expiration) > Date.now())) return;
        digital.push({ amount, upcs, until: expiration ? Date.parse(expiration) : null });
      },
      // Only confirmed on-card offers with explicit dates. Keep the nearest
      // date and largest amount on that date, never the card or product text.
      rememberExpiry(text, amount, reward = false) {
        if (!(amount > 0) || (!reward && amount < 5)) return;
        const match = String(text).match(/\bexp(?:ires?|iration(?: date)?)?\.?\s*:?\s*(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/i);
        if (!match) return;
        const [, m, d, y] = match;
        const year = y.length === 2 ? 2000 + Number(y) : Number(y);
        const end = new Date(year, Number(m) - 1, Number(d), 23, 59, 59, 999);
        if (end.getMonth() !== Number(m) - 1 || end.getDate() !== Number(d) ||
            end < Date.now() || end - Date.now() > 95 * 864e5) return;
        const old = result.expiring;
        if (!old || end.getTime() < old.end || (end.getTime() === old.end && amount > old.amount)) {
          result.expiring = { amount, end: end.getTime(), reward };
        }
      },
      summary: null, // An adapter can set its own closing message.
      emit,
      sleep,
      between,
      dollarsOff,
      fail: (status, message) => new StopRun(status, message),
      // Adapters call these as they discover offers.
      found(total, already) {
        result.total = total;
        result.already = already;
        report(`Found ${total} offers, ${already} already clipped.`);
      },
      // Clips one offer with a human-ish pause first. `fn` returns true on
      // success, false (or throws) on a per-offer failure. Throwing a StopRun
      // ends the whole run. `value` is the offer's dollar amount, if known.
      async clip(fn, gap = [400, 900], value = 0) {
        if (stopRequested) throw new StopRun("stopped", "Stopped.");
        await sleep(between(gap[0], gap[1]));
        ctx.checkStop();
        let ok = false;
        try { ok = await fn(); } catch (e) { if (e instanceof StopRun) throw e; console.log("[CouponSweep] clip error", e); }
        if (ok) {
          result.clipped++;
          if (Number.isFinite(value) && value > 0 && value < 100) result.savings += value;
        } else result.failed++;
        report(`Clipping… ${result.clipped} clipped${result.failed ? `, ${result.failed} failed` : ""}.`);
        return ok;
      },
      status: (text) => report(text),
      // For long stretches with nothing to clip (paging, moving between lists).
      checkStop() { if (stopRequested) throw new StopRun("stopped", "Stopped."); },
      async waitFor(test, ms) {
        for (let t = 0; t < ms; t += 300) {
          if (stopRequested) throw new StopRun("stopped", "Stopped.");
          if (test()) return true;
          await sleep(300);
        }
        if (stopRequested) throw new StopRun("stopped", "Stopped.");
        return !!test();
      },
      // `list` sorted biggest `value(item)` first, working each value out
      // once (values read from the page are slow to get).
      biggestFirst(list, value) {
        const v = new Map(list.map((x) => [x, value(x)]));
        return [...list].sort((a, b) => v.get(b) - v.get(a));
      },

      async prioritize(list, value, describe = x => x) {
        const sorted = ctx.biggestFirst(list, value);
        if (!opts.smart || sorted.length < 2) return sorted;
        // Optional ranking must never drop, duplicate or stall clips.
        let receive;
        try {
          const labels = sorted.map(x => {
            const o = describe(x);
            if (typeof o === "string") return o.slice(0, 400);
            return Object.entries(o).filter(([key, v]) => typeof v === "string" &&
              /title|summary|description|headline|productname|brand|^name$|^details$|^offerText$/i.test(key))
              .map(([, v]) => v).join(" ").trim().slice(0, 400);
          });
          const reply = new Promise(resolve => {
            receive = e => {
              try { resolve(JSON.parse(e.detail)); } catch { resolve(null); }
            };
            window.addEventListener("gbc:order", receive);
          });
          emit("gbc:rank", labels);
          const order = await Promise.race([reply, sleep(1500)]);
          if (Array.isArray(order) && order.length === sorted.length && new Set(order).size === sorted.length &&
            order.every(i => Number.isInteger(i) && i >= 0 && i < sorted.length)) return order.map(i => sorted[i]);
        } catch { /* keep discount order */ }
        finally { if (receive) window.removeEventListener("gbc:order", receive); }
        return sorted;
      },

      // ── For adapters that drive the page ──
      // Pages that load more coupons as you scroll: scrolls to the bottom
      // until three rounds in a row bring in nothing new, then back to the
      // top. `count()` says how many are loaded; `label` ends the status line.
      async scrollToLoad(count, { max = 100, label = "so far" } = {}) {
        let last = -1;
        for (let stable = 0, i = 0; stable < 3 && i < max; i++) {
          ctx.checkStop();
          window.scrollTo(0, document.body.scrollHeight);
          await sleep(1200);
          const n = count();
          stable = n === last ? stable + 1 : 0;
          last = n;
          report(`Loading coupons… ${n} ${label}`);
        }
        window.scrollTo(0, 0);
      },
      // The coupon a button belongs to: the text of its nearest ancestor
      // (up to six levels) that shows an amount ($ or %).
      cardText(el) {
        for (let i = 0; i < 6 && el; i++, el = el.parentElement) {
          if (/[$%]/.test(el.innerText || "")) return el.innerText;
        }
        return "";
      },
    };

    try {
      report("Looking up offers…");
      await adapter.run(ctx);
      if (result.failed) result.status = "partial";
      const left = result.total - result.already;
      result.message = ctx.summary || (left === 0
        ? `All ${result.total} offers were already clipped.`
        : `Clipped ${result.clipped} of ${left} new offers${result.failed ? ` (${result.failed} failed)` : ""}.`);
    } catch (e) {
      if (e instanceof StopRun) {
        result.status = e.status;
        if (e.status === "full") {
          result.remaining = Math.max(0, result.total - result.already - result.clipped);
          e.message += " " + result.remaining + " still unclipped.";
        }
        result.message = result.clipped ? `Clipped ${result.clipped}. ${e.message}` : e.message;
      } else {
        result.status = "error";
        result.message = `Something went wrong: ${e?.message || e}`;
        console.error("[CouponSweep]", e);
      }
    }

    running = false;
    setPanel(result.message, result.status === "ok" ? 1 : null);
    const btn = panel.querySelector('[data-role="btn"]');
    btn.textContent = "Close";
    if (result.status === "ok") autoDismiss();
    if (digital.length) result.digital = digital;
    emit("gbc:done", result);
  }

  window.__gbc = {
    register(a) {
      adapter = a;
      document.documentElement.dataset.gbcReady = "1";
      syncFab();
      // Single-page sites change routes without reloading.
      let t = null;
      new MutationObserver(() => { clearTimeout(t); t = setTimeout(syncFab, 300); })
        .observe(document.body, { childList: true, subtree: true });
    },
  };

  window.addEventListener("gbc:run", (e) => {
    let opts = {};
    try { opts = JSON.parse(e.detail); } catch {}
    run(opts);
  });
  window.addEventListener("gbc:stop", () => {
    if (running) requestStop();
  });
})();
