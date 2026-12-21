// Target Circle adapter.
//
// Read the standard "Coupons to apply" grid as before. On Top Deals also
// check personalized bonuses, which can be absent from that grid.
//
// Listing: redsky's recommended-promotions endpoint for that grid, paged with
// `page_token`. Each offer carries `added` (already saved) and `auto_applied`.
// Saving: POST loyalty_guest_offerlists/v1/external/<offerId>, the same call
// the site's Save button makes.
//
// Target's bot protection (PerimeterX) answers fast bursts with HTTP 435 and a
// CAPTCHA page, so this adapter is deliberately slow and stops on the first one.

(() => {
  const FALLBACK = {
    redskyBase: "https://redsky.target.com",
    redskyKey: "9f36aeafbe60771e321a7cc95a78140772ab3e96",
    apiBase: "https://api.target.com",
    apiKey: "a5ae7fb188e78581614e4909f407462d8392b977",
    clientKey: "NX1a8HGstVgSEONL1pMdNw==",
    savePath: "loyalty_guest_offerlists/v1/external",
  };

  function config() {
    const s = window.__CONFIG__?.services || {};
    const api = s.apiPlatform || {};
    const keys = api.circleOfferLoyaltyKeys || {};
    return {
      redskyBase: s.redskyAggregations?.baseUrl || s.redsky?.baseUrl || FALLBACK.redskyBase,
      redskyKey: s.redskyAggregations?.apiKey || s.redsky?.apiKey || window.__CONFIG__?.defaultServicesApiKey || FALLBACK.redskyKey,
      apiBase: (api.baseUrl || FALLBACK.apiBase).replace(/\/$/, ""),
      apiKey: keys.loyaltyApiKey || FALLBACK.apiKey,
      clientKey: keys.loyaltyClientKey || FALLBACK.clientKey,
      savePath: (api.apis?.loyaltyGuestOfferLists?.endpointPaths?.postOfferV1 || FALLBACK.savePath).replace(/^\//, ""),
    };
  }

  function cookie(name) {
    const hit = document.cookie.split("; ").find((c) => c.startsWith(name + "="));
    return hit ? decodeURIComponent(hit.slice(name.length + 1)) : "";
  }

  // The store the site is pricing for, e.g. fiatsCookie = "DSI_1234|DSN_…".
  const storeId = () => (cookie("fiatsCookie").match(/DSI_(\d+)/) || [])[1] || "";

  async function getJson(url, ctx) {
    const r = await fetch(url, { credentials: "include" });
    const text = await r.text();
    if (r.status === 429) throw ctx.fail("blocked", "Target asked to slow down. Try later.");
    if (r.status === 435 || /px-captcha/.test(text)) {
      throw ctx.fail("blocked", "Target wants a quick human check. Reload the deals page, complete it if asked, then run again.");
    }
    if (!r.ok) throw ctx.fail("error", `Target's offer list failed (HTTP ${r.status}).`);
    return JSON.parse(text);
  }

  // Top Deals repeats the same /pl/ link in "just for you" and "Coupons
  // & more". Only use the button inside that offer's own list item.
  const topDeals = () => location.pathname.startsWith("/c/top-deals/");
  function bonuses() {
    const cards = new Map();
    for (const link of document.querySelectorAll('li a[href*="/pl/"]')) {
      const id = link.pathname.match(/^\/pl\/(\d+)\/?$/)?.[1];
      const item = link.closest("li");
      if (!id || link.origin !== location.origin || !item?.getClientRects().length) continue;
      const buttons = item.querySelectorAll("button");
      if (buttons.length !== 1) continue;
      const button = buttons[0];
      const label = (button.getAttribute("aria-label") || "").trim();
      const action = button.innerText.trim();
      const title = link.getAttribute("aria-label") || link.innerText;
      const bonus = /^Target Circle Bonus:/i.test(title) || /^Target Circle\s/i.test(item.innerText);
      if (!bonus || !/^(Apply|Applied|Activate|Activated)\b/i.test(label)) continue;
      const applied = /^(Applied|Activated)\b/i.test(label);
      // Never spend a rewards balance, enroll, or follow a checkout link.
      const apply = /^Apply (?:\$\d+(?:\.\d{1,2})?|\d+%) off\b/i.test(label) &&
        /^Apply(?: (?:\$\d+(?:\.\d{1,2})?|\d+%) off)?$/i.test(action);
      const activate = /^Activate\b/i.test(label) && /^Activate(?: bonus)?$/i.test(action);
      if (!applied && ((!apply && !activate) || /\b(redeem|payment|subscribe|enroll|join|trial)\b/i.test(label))) continue;
      const ready = !button.disabled && button.getAttribute("aria-disabled") !== "true" &&
        button.getClientRects().length > 0;
      const old = cards.get(id);
      if (!old || applied || (!old.applied && ready)) cards.set(id, { id, button, applied, ready, label });
    }
    return cards;
  }

  function checkPage(ctx) {
    ctx.checkStop();
    if (!topDeals()) throw ctx.fail("partial", "Target left Top Deals before bonus checks finished.");
    if (document.querySelector('#px-captcha, iframe[src*="captcha"]')) {
      throw ctx.fail("blocked", "Target wants a human check. Try again later.");
    }
  }

  async function clipBonuses(ctx, cards) {
    const pending = cards.filter(c => !c.applied);
    const confirmed = [];
    for (const { id, label } of ctx.biggestFirst(pending, c => ctx.dollarsOff(c.label))) {
      checkPage(ctx);
      const ok = await ctx.clip(async () => {
        checkPage(ctx);
        const card = bonuses().get(id);
        if (!card?.ready || card.applied || card.label !== label) return false;
        card.button.click();
        // A click can update both copies optimistically. Allow time for a
        // rollback and never press the same button twice in one run.
        const applied = () => {
          checkPage(ctx);
          return bonuses().get(id)?.applied;
        };
        if (!await ctx.waitFor(applied, 4500)) return false;
        await ctx.sleep(1200);
        return applied();
      }, [900, 1800], ctx.dollarsOff(label));
      if (!ok) throw ctx.fail("partial", "Target didn't confirm a bonus. Try again later.");
      confirmed.push(id);
    }
    if (confirmed.length) {
      const final = bonuses();
      if (confirmed.some(id => !final.get(id)?.applied)) {
        throw ctx.fail("partial", "Target changed a bonus selection. Some bonuses may conflict.");
      }
    }
  }

  window.__gbc.register({
    id: "target",
    name: "Target Circle",
    isCouponPage: () => topDeals() || location.pathname.startsWith("/deals") || location.pathname.startsWith("/circle"),

    async run(ctx) {
      const onTopDeals = topDeals();
      const cfg = config();
      const store = storeId();
      const visitor = cookie("visitorId");
      if (!store || !visitor) throw ctx.fail("error", "Couldn't tell which Target store you use. Open target.com, pick your store, then run again.");

      const params = new URLSearchParams({
        key: cfg.redskyKey,
        visitor_id: visitor,
        placement_id: "deals_offer_grid_tap",
        pricing_store_id: store,
        page: "/deals/all",
        channel: "WEB",
        purchasable_store_ids: store,
      });
      const listUrl = `${cfg.redskyBase}/redsky_aggregations/v1/web/get_circle_noncircle_recommended_promotions_v1?${params}`;

      const offers = new Map();
      const seenPages = new Set();
      let token = null;
      for (let page = 0; page < 40; page++) {
        ctx.checkStop();
        if (onTopDeals) checkPage(ctx);
        const json = await getJson(listUrl + (token ? `&page_token=${encodeURIComponent(token)}` : ""), ctx);
        const deals = json?.data?.recommended_deals;
        if (!Array.isArray(deals?.deals)) throw ctx.fail("error", "Target didn't return its coupon list. Try later.");
        for (const d of deals.deals) {
          const o = d.circle_offer;
          if (o?.id && (!offers.has(String(o.id)) || o.added)) offers.set(String(o.id), o);
        }
        ctx.status(`Loading offers… ${offers.size} so far`);
        token = deals?.pagination?.next_token;
        // Some pages contain only automatic deals or repeats. Continue
        // when the site supplies a new cursor, stopping on a cycle.
        if (!token || seenPages.has(token)) break;
        seenPages.add(token);
        await ctx.sleep(ctx.between(1200, 2200));
      }

      // Let the signed-in page finish rendering while the grid loads.
      const pageOffers = new Set();
      const loaded = () => bonuses().size || document.querySelector('a[aria-label^="Target Circle Coupon:"]');
      if (onTopDeals) {
        await ctx.waitFor(() => { checkPage(ctx); return loaded(); }, 4500);
        for (const card of bonuses().values()) {
          const offer = offers.get(card.id);
          if (!offer) continue;
          if (card.applied) offer.added = true;
          // Prefer the site's own Apply button when both sources list a
          // pending bonus. A grid save alone may not select the discount.
          else if (card.ready && offer.offer_status === "active" && !offer.added && !offer.auto_applied) {
            pageOffers.add(card.id);
          }
        }
      }
      const all = [...offers.values()].filter((o) => o.offer_status === "active" && !pageOffers.has(String(o.id)));
      if (ctx.opts.compare) for (const o of all) if (o.added) ctx.savedOffer(o);
      const todo = await ctx.prioritize(all.filter((o) => !o.added && !o.auto_applied), ctx.dollarsOff);
      ctx.found(all.length, all.length - todo.length);

      let failStreak = 0;
      for (const o of todo) {
        if (onTopDeals) checkPage(ctx);
        const ok = await ctx.clip(async () => {
          const url = `${cfg.apiBase}/${cfg.savePath}/${o.id}?location_id=${encodeURIComponent(store)}`;
          const r = await fetch(url, {
            method: "POST",
            credentials: "include",
            headers: { Authorization: cfg.clientKey, "x-api-key": cfg.apiKey },
          });
          if (r.status === 401 || r.status === 403) throw ctx.fail("login", "Sign in to target.com first, then run again.");
          if (r.status === 429) throw ctx.fail("blocked", "Target asked to slow down. Try later.");
          if (r.status === 435) throw ctx.fail("blocked", "Target wants a quick human check. Reload the deals page, complete it if asked, then run again.");
          if (!r.ok) console.log("[CouponSweep] Target save failed", o.id, r.status, await r.text().catch(() => ""));
          return r.ok;
        }, [900, 1800], ctx.dollarsOff(o));
        if (ok) ctx.savedOffer(o);
        failStreak = ok ? 0 : failStreak + 1;
        // Usually means the saved-offers limit was reached.
        if (failStreak >= 5) throw ctx.fail("error", "Target stopped accepting saves (you may have hit its saved-offer limit).");
      }
      if (onTopDeals) {
        checkPage(ctx);
        ctx.status("Checking Target Circle bonuses…");
        if (!loaded()) throw ctx.fail("partial", "Target didn't load personalized offers. Try later.");
        // The API and the page can disagree until refresh. Don't repeat
        // a save already handled by the regular grid, even on a stale tab.
        const latest = bonuses();
        if ([...pageOffers].some(id => !latest.has(id))) {
          throw ctx.fail("partial", "A Target bonus disappeared before it could be verified.");
        }
        const extras = [...latest.values()].filter(c => !offers.has(c.id) || pageOffers.has(c.id));
        if (extras.length) {
          ctx.found(all.length + extras.length, all.length - todo.length + extras.filter(c => c.applied).length);
          await clipBonuses(ctx, extras);
        }
      }
    },
  });
})();
