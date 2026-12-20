// Development only until signed-in verification. The same Clip button also
// appears on Cash Back, Rewards and Rebate tiles. Require a digital coupon
// badge on the same tile and a stable success state for the same offer ID.
(() => {
  const cards = () => {
    const byId = new Map();
    for (const card of document.querySelectorAll("[data-offer-id]")) {
      const id = card.dataset.offerId;
      if (!id || !card.getClientRects().length || byId.has(id)) continue;
      if (!/^digital coupon$/im.test(card.innerText.trim()) ||
          /^(cash back|rebate|rewards)$/im.test(card.innerText.trim())) continue;
      byId.set(id, card);
    }
    return byId;
  };
  const add = card => card?.querySelector('button[aria-label="Clip this deal"]:not(:disabled):not([aria-disabled="true"])');
  const saved = card => !!card?.querySelector('button[aria-label="Deal added"],button[aria-label="Deal clipped"],button[aria-label="See eligible items"],button[aria-label="View details"]') &&
    !card.querySelector('button[aria-label="Clip this deal"]');
  const check = ctx => {
    ctx.checkStop();
    const page = document.body.innerText;
    if (/verify you are human|access denied|too many requests|unusual traffic|captcha/i.test(page)) {
      throw ctx.fail("blocked", "Dollar General asked for a check. Stop and try later.");
    }
    if (/sign-?in|login/i.test(location.pathname) || /^sign in$/im.test(page) ||
        document.querySelector('[role="dialog"] input[type="password"]')) {
      throw ctx.fail("login", "Sign in at Dollar General and reopen the coupons page.");
    }
  };

  window.__gbc.register({
    id: "dollargeneral",
    name: "Dollar General",
    isCouponPage: () => location.pathname === "/deals/coupons",
    async run(ctx) {
      if (location.pathname !== "/deals/coupons") throw ctx.fail("login", "Open the signed-in coupons page.");
      if (!(await ctx.waitFor(() => { check(ctx); return cards().size > 0; }, 12000))) {
        throw ctx.fail("error", "No digital coupon tiles found. Check the coupons page.");
      }
      await ctx.scrollToLoad(() => { check(ctx); return cards().size; });
      const all = cards();
      const available = [...all.keys()].filter(id => add(all.get(id)));
      const already = [...all.values()].filter(saved).length;
      if (!available.length && !already) throw ctx.fail("error", "No recognized coupon buttons.");
      const todo = ctx.biggestFirst(available, id => ctx.dollarsOff(all.get(id).innerText));
      ctx.found(todo.length + already, already);
      for (const id of todo) {
        const value = ctx.dollarsOff(all.get(id).innerText);
        const ok = await ctx.clip(async () => {
          check(ctx);
          const button = add(cards().get(id));
          if (!button) return false;
          button.scrollIntoView({ block: "center" });
          button.click();
          if (!await ctx.waitFor(() => { check(ctx); return saved(cards().get(id)); }, 6000)) return false;
          await ctx.sleep(800);
          check(ctx);
          return saved(cards().get(id));
        }, [950, 1700], value);
        if (!ok) throw ctx.fail("error", "Could not confirm the last coupon. Check your Dollar General wallet.");
      }
    },
  });
})();
