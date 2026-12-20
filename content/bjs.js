// BJ's Wholesale Club adapter.
//
// The clip itself is one request (GET api.bjs.com/digital/live/api/v1.0/
// store/<club>/coupons/activate?offerId=…), but it carries the site's own
// auth, so this adapter presses the page's own "CLIP" buttons and BJ's code
// sends every request. /myCoupons loads 60 more coupons per scroll to the
// bottom; a clip counts once its CLIP button is gone or no longer says CLIP.

(() => {
  const clipButtons = () => [...document.querySelectorAll('button[data-testid="coupon-btn"]')]
    .filter((b) => /^(\+\s*)?CLIP( TO CARD)?$/i.test((b.innerText || "").trim()));
  const clipped = (b) => !b.isConnected || !/^(\+\s*)?CLIP( TO CARD)?$/i.test((b.innerText || "").trim());

  window.__gbc.register({
    id: "bjs",
    name: "BJ's",
    isCouponPage: () => location.pathname.toLowerCase().startsWith("/mycoupons"),

    async run(ctx) {
      if (/signin/i.test(location.pathname)) throw ctx.fail("login", "Sign in to bjs.com first, then run again.");
      if (!(await ctx.waitFor(() => document.querySelectorAll('button[data-testid="coupon-btn"]').length > 0 || /Clipped/i.test(document.body.innerText), 10000))) {
        throw ctx.fail("login", "No coupons showed up. Sign in to bjs.com, open My Coupons, then run again.");
      }

      await ctx.scrollToLoad(() => clipButtons().length, { label: "to clip so far" });

      const todo = await ctx.prioritize(clipButtons(), (b) => ctx.dollarsOff(ctx.cardText(b)), ctx.cardText);
      const totalBtns = document.querySelectorAll('button[data-testid="coupon-btn"]').length;
      const already = Math.max(0, totalBtns - todo.length);
      ctx.found(Math.max(totalBtns, todo.length), already);
      if (!todo.length && !already) ctx.summary = "All coupons on this page were already clipped.";

      let failStreak = 0;
      for (const b of todo) {
        const text = ctx.cardText(b);
        const value = ctx.dollarsOff(text); // Read before the button changes.
        const ok = await ctx.clip(async () => {
          if (!b.isConnected) return false;
          b.scrollIntoView({ block: "center" });
          b.click();
          return ctx.waitFor(() => clipped(b), 6000);
        }, [450, 900], value);
        if (ok) ctx.rememberExpiry(text, value);
        failStreak = ok ? 0 : failStreak + 1;
        if (failStreak >= 5) {
          if (/please refresh the page/i.test(document.body.innerText)) {
            throw ctx.fail("error", "BJ's asked to refresh the page. Reload My Coupons and run again.");
          }
          throw ctx.fail("error", "BJ's stopped accepting clips. Your card may be full; check BJ's page for a message.");
        }
      }
    },
  });
})();
