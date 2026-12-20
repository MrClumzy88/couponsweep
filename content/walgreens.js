// Walgreens adapter.
//
// Walgreens builds its clip address from per-account settings in the page, so
// this adapter presses the page's own "Clip" buttons and Walgreens' code sends
// every request; the button disappears once Walgreens confirms. The offers
// page loads about 50 more coupons each time it's scrolled to the bottom.
// Accounts hold at most 200 clipped coupons, so the biggest dollar amounts go
// first.

(() => {
  const clipButtons = () => [...document.querySelectorAll('button[id^="clip"]')]
    .filter((b) => /^Clip\b/i.test((b.getAttribute("aria-label") || b.innerText || "").trim()));
  const clipped = (b) => !b.isConnected || !/^Clip\b/i.test((b.getAttribute("aria-label") || b.innerText || "").trim());

  window.__gbc.register({
    id: "walgreens",
    name: "Walgreens",
    isCouponPage: () => location.pathname.startsWith("/offers/"),

    async run(ctx) {
      if (/\/login|\/signin/i.test(location.pathname)) throw ctx.fail("login", "Sign in to walgreens.com first, then run again.");
      if (!(await ctx.waitFor(() => clipButtons().length > 0 || /clipped/i.test(document.body.innerText), 10000))) {
        throw ctx.fail("login", "No coupons showed up. Sign in to walgreens.com, open the coupons page, then run again.");
      }

      await ctx.scrollToLoad(() => clipButtons().length, { label: "to clip so far" });

      const todo = await ctx.prioritize(clipButtons(), (b) => ctx.dollarsOff(ctx.cardText(b)), ctx.cardText);
      const todoSet = new Set(todo);
      const clippedButtons = [...document.querySelectorAll('button[id^="clip"]')].filter((b) => !todoSet.has(b)).length;
      const already = clippedButtons || [...document.querySelectorAll("span, div, p")]
        .filter((el) => !el.closest('nav, header, [role="tablist"], [role="tab"]') && el.children.length === 0 && /^clipped$/i.test((el.textContent || "").trim())).length;
      ctx.found(todo.length + already, already);
      if (!todo.length && !already) ctx.summary = "All coupons on this page were already clipped.";

      const checkLimits = () => {
        const text = document.body.innerText;
        if (/verify (?:that )?you are human|access denied|too many requests/i.test(text)) {
          throw ctx.fail("blocked", "Walgreens requested a check. Try again later.");
        }
        if (/(?:reached|exceeded|already clipped).{0,45}(?:coupon limit|clipping limit|maximum number of coupons)|cannot clip any more coupons/i.test(text)) {
          throw ctx.fail("full", "Your Walgreens card is full.");
        }
      };
      let failStreak = 0;
      for (const b of todo) {
        const text = ctx.cardText(b);
        const value = ctx.dollarsOff(text); // Read before the button goes.
        const ok = await ctx.clip(async () => {
          checkLimits();
          if (!b.isConnected) return false;
          b.scrollIntoView({ block: "center" });
          b.click();
          return ctx.waitFor(() => { checkLimits(); return clipped(b); }, 6000);
        }, [700, 1400], value);
        if (ok) ctx.rememberExpiry(text, value);
        failStreak = ok ? 0 : failStreak + 1;
        if (failStreak >= 5) {
          throw ctx.fail("error", "Walgreens stopped accepting clips. Your account may be full (it holds up to 200 clipped coupons).");
        }
      }
    },
  });
})();
