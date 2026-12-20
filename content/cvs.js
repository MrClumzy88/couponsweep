// CVS ExtraCare adapter.
//
// CVS's "send to card" request carries an encrypted account key, a device
// token and tracing IDs that only its own page code produces, so this adapter
// presses the page's own "Send to card" buttons and CVS's code sends every
// request. The ExtraCare page loads ten more coupons each time it's scrolled
// to the bottom, so everything is loaded first. Sending an ExtraBucks reward
// to the card only makes it usable at checkout; nothing is spent.

(() => {
  const coupons = () => [...document.querySelectorAll(".coupon-container-new-ui")];
  const sendButton = (c) => [...c.querySelectorAll("button.sc-send-to-card-action")].find((b) => /send to card/i.test(b.innerText || ""));
  const onCard = (c) => /\bOn card\b/i.test(c.innerText);

  window.__gbc.register({
    id: "cvs",
    name: "CVS ExtraCare",
    isCouponPage: () => location.pathname.startsWith("/extracare"),

    async run(ctx) {
      if (/account-login/.test(location.pathname)) throw ctx.fail("login", "Sign in to cvs.com first, then run again.");
      if (!(await ctx.waitFor(() => coupons().length > 0, 10000))) {
        throw ctx.fail("login", "No ExtraCare coupons showed up. Sign in to cvs.com, open the ExtraCare page, then run again.");
      }

      await ctx.scrollToLoad(() => coupons().length, { max: 200 });

      const all = coupons();
      const expiry = text => {
        const reward = text.match(/\$\s?(\d{1,3}(?:\.\d{1,2})?)\s*extrabucks\b/i);
        if (reward && !/\b(?:earn|get|spend|buy)\b/i.test(text)) ctx.rememberExpiry(text, Number(reward[1]), true);
        else if (!reward) ctx.rememberExpiry(text, ctx.dollarsOff(text));
      };
      for (const c of all) if (onCard(c)) expiry(c.innerText);
      const todo = all.filter((c) => !onCard(c) && sendButton(c));
      ctx.found(all.length, all.length - todo.length);

      // CVS sometimes refuses individual coupons and says so on the card
      // ("We're currently fixing an issue with this deal or reward"). Those
      // count as failed but don't mean CVS is refusing the whole run.
      const refusedByCvs = (c) => /fixing an issue|try again later/i.test(c.innerText);

      let failStreak = 0;
      for (const c of todo) {
        const text = c.innerText;
        const value = ctx.dollarsOff(text); // Read before the card changes.
        const ok = await ctx.clip(async () => {
          const button = sendButton(c);
          if (!button) return onCard(c);
          button.scrollIntoView({ block: "center" });
          button.click();
          if (!(await ctx.waitFor(() => onCard(c) || refusedByCvs(c), 6000))) return false;
          await ctx.sleep(800);
          return onCard(c);
        }, [700, 1400], value);
        if (ok) expiry(text);
        failStreak = ok || refusedByCvs(c) ? 0 : failStreak + 1;
        if (failStreak >= 5) throw ctx.fail("blocked", "CVS stopped accepting coupons. Wait a while, reload the page, and run again.");
      }
    },
  });
})();
