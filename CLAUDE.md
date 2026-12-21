# CouponSweep — notes for contributors and coding agents

A Chrome MV3 extension that clips digital coupons from the user's own
signed-in browser. README.md covers install, layout and how to add a store.
This is a public project: keep it free of personal data and hard-coded per-user
values (store IDs, account numbers, tokens). Read everything per-user from the
page at run time.

## Ground rules

- Each store (or family of stores sharing a backend) is one adapter in
  `content/<id>.js`, registered with the shared runner (`content/runner.js`).
  Adapters list offers and clip them the way the site does, from the page's own
  JS world, one at a time with jittered pauses.
- When a site answers with a sign-in wall, CAPTCHA or rate limit, the adapter
  stops and tells the user. Don't add workarounds for bot protection: no forged
  or copied tracing headers, no CAPTCHA solving, no fingerprint spoofing.
- Endpoints change. When one breaks, find the current request by reading the
  site's loaded JS bundles or watching the site's own request, not by guessing.
- Chrome throttles timers in background tabs, so the runner's pauses are timed
  by the service worker (`gbc:sleep` → `content/bridge.js` → `background.js`).
- Runs go in lanes (`background.js`): each API adapter family is its own lane,
  and every `drivesPage` store (one that scrolls and presses buttons) shares
  one lane. Lanes run at the same time; stores in a lane take turns. Mark a new
  page-driving store `drivesPage: true` in `stores.js`.
- Pass each offer's dollar value as the third argument to `ctx.clip()`
  (`ctx.dollarsOff(textOrOffer)` reads "$X off" / "Save $X"; read it before
  clicking, since card text changes). It feeds the popup's monthly total.
- New stores go in `stores.js`, `manifest.json` (host_permissions and
  content_scripts) and the README's store table. Then run
  `node scripts/build-pages.mjs` to rebuild the help website in `docs/`
  (one page per store); `scripts/check.mjs` fails until it's rebuilt.
- Shared code (as of 2026-12-06): all rebate matching (Ibotta, Checkout 51,
  coupons.com, stacks, the Fetch list) is pure code in `matcher.js`;
  `background.js` only opens tabs, fetches and saves. Helpers used by the
  background and the pages are in `util.js` (new root files must also go on
  the `cp` line in release.yml). Page-driving adapters use
  `ctx.scrollToLoad`, `ctx.cardText` and `ctx.biggestFirst` from runner.js.
- Run `node --test scripts/behavior.mjs` on Node 22 alongside the static checks.
  Use `python scripts/smoke.py` with Playwright Chromium for a fresh offline
  profile covering the popup, Albertsons, Kroger, Walgreens, CVS, Dollar General and rebates.
  The runner reports `partial` for failed clips and Kroger and Walgreens report `full`
  with the remaining count. The next run always checks the live list again.
- Smart clipping (2026-12-20) uses `ctx.prioritize` to sort the entire
  eligible list. The worker returns one validated permutation per requested
  run. Never send saved receipts to the store page. `ctx.savedOffer` collects
  explicit barcodes on confirmed digital offers only for opt-in comparisons.
  Results store matches only. `receiptInsights` compares item prices and
  sales, without attributing the difference to the extension.
- Testing without real accounts (2026-12-06): Playwright (Python) can load the
  unpacked extension in headless Chromium (`launch_persistent_context` with
  `--load-extension`) and fake each site with `context.route`. Add
  `--host-resolver-rules=MAP * ~NOTFOUND` so nothing reaches a real store.
  Tabs the extension opens in the background miss the routing, so open the
  fake pages first; runs reuse open tabs. Service-worker fetches (Checkout 51)
  are routed fine.

## Store notes (as of 2026-10-31)

- **Dollar General (development only, 2026-12-20)**: public /deals/coupons
  clientlib-base (CouponTileV1/V2) uses data-offer-id and the same "Clip this
  deal" aria-label across deal types. Only touch tiles labeled Digital Coupon.
  Test with `python scripts/smoke.py` (Playwright with Chromium, offline).
  Excluded from manifest until verified on a signed-in page. Check signed-in
  navigation text, clipping confirmation and any load-more controls. Then add
  manifest entries, update stores.js, README and rebuild help.
- **H-E-B**: list = `/_next/data/<buildId>/en/digital-coupon/coupon-selection/all-coupons.json`
  (cursor pages; `clippedStatus` only when signed in). Clip = plain GraphQL
  `mutation CouponClip { clip(id) }` / `clipGroup(id)` on `/graphql`.
- **Target**: list = redsky `get_circle_noncircle_recommended_promotions_v1`,
  placement `deals_offer_grid_tap`, paged with `page_token`. Save = POST
  `api.target.com/loyalty_guest_offerlists/v1/external/<offerId>?location_id=<store>`.
  Toolbar and daily runs open Top Deals. The grid API still uses /deals/all.
  Personalized bonuses can appear twice. Use the /pl/ link ID to deduplicate,
  only act on the matching card and check for Applied or Activated after a delay.
  Applied in cart can appear with an empty cart. The saved-deals counter
  alone does not verify a bonus. Never redeem rewards or enroll in trials.
  PerimeterX returns HTTP 435 + CAPTCHA on bursts.
- **Albertsons family** (`content/albertsons.js`, 19 banners): list = GET
  `/abs/pub/web/j4u/api/ecomgallery?offerPgm=PD-CC-MF-SC&storeId=…`
  (`status` "C"/"U"); clip = POST `/abs/pub/web/j4u/api/offers/clip`. Needs the
  page's shopper token, store id and IBM client id/secret (from `window.AB`,
  `window.SWY`). Coupons page is `/loyalty/coupons-deals`. Akamai blocks bursts.
  Group rows by (offerPgm or SC, offerId) within a single fresh gallery.
  A confirmed clipped row takes precedence. Keep distinct programs separate.
  Points-redemption rewards aren't in the gallery feed.
- **Kroger family** (`content/kroger.js`, 18 banners): list = GET
  `/atlas/v1/savings-coupons/v2/coupons` (72/page by `page.offset`;
  `addedToCard`, `canBeAddedToCard`, `savings`); clip = POST
  `/atlas/v1/savings-coupons/v1/clip-unclip` `{action:"CLIP", couponId}`.
  Both return 400 `LAF_OBJECTS_REQUIRED` without the store-context headers
  (`x-laf-object`, `x-modality`, `X-Facility-Id`…) the site keeps in memory;
  `content/kroger-context.js` (document_start) records them from the site's own
  /atlas/ requests. Never copy `x-kroger-channel` (the site sets it several
  times; merged values are rejected). Capacity varies (422
  `TooManyCouponsOnCard`), so the adapter clips highest `savings` first.
- **CVS ExtraCare** (`content/cvs.js`): the send-to-card POST carries an
  encrypted account key (`ecKey`), hashed card number, device token and GRID
  tracing header from CVS's own code, so the adapter drives the page:
  `/extracare/home` loads 10 more coupons per scroll to the bottom; cards are
  `.coupon-container-new-ui`, button `button.sc-send-to-card-action` ("Send to
  card"); success = the card says "On card".
- **Walgreens** (`content/walgreens.js`): clip is a plain POST
  `{id, offerStartDate, offerEndDate, source, redemptionType}`, but its URL comes
  from per-account page config, so the adapter drives the page instead:
  `/offers/offers.jsp` loads ~50 more per scroll; buttons
  `button[id^="clip"]` with aria-label "Clip coupon"/"Clip rebate"; success =
  the button disappears. Accounts hold 200 clipped coupons
  (`/offers/v1/svc/coupons/clipped` → `summary.maxClippingLimit`), so the
  adapter clips the largest recognized discount in the card text first.
- **BJ's** (`content/bjs.js`): list = `api.bjs.com/digital/live/api/v1.0/member/available/offers`;
  clip = GET `…/v1.0/store/<club>/coupons/activate?offerId=…` with the site's
  auth, so the adapter drives the page: `/myCoupons` loads 60 more per scroll;
  buttons `button[data-testid="coupon-btn"]` reading "CLIP"; success = the
  button is gone or no longer says CLIP. The list POST body is
  `{pagesize, brand, category, indexForPagination, isPrev, isNext, searchString,
  membershipNumber, zipcode}`, but direct requests from extension code (even
  with cookies) get Akamai "Access Denied" 403, so a request-based adapter isn't
  viable; don't try to get past that. Pause is 450–900 ms per coupon.
  (fenerty/bjs-coupon-clipper is a separate, unlicensed userscript; don't copy
  from it.)
- **Walmart Cash**: the offer API (persisted `GetAllOffersPageQuery`,
  `clipRewardPromotionEngine`) answers HTTP 429 unless the site's own tracing
  headers are present, so the adapter drives the page instead: cards in
  `[data-testid="all-offer-tiles-container"]`, click
  `[data-testid^="qa-id-walmartReward-"] .pointer`; success = the card says
  "Offer claimed" and stays that way (the UI flips optimistically and reverts
  on failure); pager button `aria-label="Next Page"`, 50 offers per page.
  All-offers lists only part of the offers. The rest show up in product search
  `/browse?facet=reward_eligible:Walmart Cash eligible`: product cards are
  `main [data-item-id]`; an unclaimed offer is a
  `label[id^="product-reward-toggle-clip-checkbox-label-"]` reading "Get $X
  Walmart Cash" (click the label); claimed cards say "$X claimed"; "Walmart
  Cash available" means pick an option first (skipped). Claims land in
  `/offer/claimed-offers` as the same campaigns. Search returns nothing past
  page 10 (~400 products) though its pager shows 25, so the adapter walks the
  department links (`cat_id` + the same facet) instead. It moves there with
  `window.next.router.push` so the content script survives; a full page load
  would end the run. The "In-store" toggle is a sticky per-user setting; the
  adapter leaves it alone.
- **Albertsons receipts** (`content/albertsons-purchases.js`, document_start
  on `/order-account/*`): `/order-account/orders` lists in-store receipts
  with POST `/order-account/api/instore` `{params:{clubcard}, token}`; the
  same call with `params.id` returns a receipt's `items` (name, UPC as `id`,
  quantity, prices, discounts). One account covers every banner (Tom Thumb
  receipts show on albertsons.com). History goes back about a year. The
  script reuses the page's own request body; never store the token.
  Compare receipt IDs as strings, keeping the original type for site calls.
  A sync without additions or aged-out receipts leaves the cache alone.
  `posDateTime` is local store time written with a "Z".
- **Background worker** (as of 2026-11-22): Chrome stops an idle MV3
  worker after ~30 s, and waiting on a page (a timer) isn't activity, so a
  run died silently and `live` said "Reading…" forever. `enqueue` pings
  `chrome.runtime.getPlatformInfo` every 20 s while a run is going, and a
  fresh worker marks any leftover `live` entry "Interrupted". Tabs open from
  before an extension reload keep the old scripts and never answer;
  `syncPurchases` and `startRunner` reload such a tab once. The rebates page
  shows the run's step from `rebateStep` (set in `runIbotta`).
- **Rebate matching** (`matcher.js`): Ibotta offers carry `terms` with the
  covered products ("• Plain\n• Vanilla", often "…, 32 oz only") and a
  `description` size limit. Only "exact" matches are added; brand-only
  matches are "possible". Offer names' non-category words are product lines
  ("Oikos Pro" ≠ "Oikos Triple Zero").
- **Ibotta** (`content/ibotta.js`, as of 2026-11-15): a rebate app, opt-in
  and `risky: true` (Ibotta's terms ban "programmatic means"; a closed
  account loses its cash), so it runs only after the popup's warning is
  accepted (`settings.riskAccepted.ibotta`, mirrored to the page as
  `data-gbc-risk`) and never in the daily run. `runIbotta` in background.js
  runs each checked store's Ibotta page from `rebates.js` in turn. Use the
  signed-in URLs `/retailers/<Name>/<id>`; `/retailers/groups/…` says
  "couldn't find that retailer" once signed in. Cards `.item-offer-card`,
  button `aria-label="Add offer to list"` → "Offer added to list" (Ibotta's
  code sends PUT `api.ibotta.com/v2/customers/<you>/offers/<id>.json`).
  "LOCKED" offers have no button. The page loads every offer for the store
  into `$nuxt.$store.state.offers` (about 490 at Albertsons, each with
  `terms`, `retailers`, `activated`, `expiration`) but shows only about 100;
  category filter checkboxes (`?selectedCategoryIds=`) show the rest.
  The adapter never adds every offer: mode "scan" reads, mode "add" presses
  + only on the ids the matcher picked. New
  devices and full page loads can land on `authenticate.ibotta.com` with an
  emailed 6-digit code: stop and let the user do it.
- **Chase Offers** (`content/chase.js`): a bank account, so the adapter drives
  the page and stays out of the daily run (`noDaily`). The whole list is in the
  page at `#/dashboard/merchantOffers/offerCategoriesPage?offerCategoryName=ALL`
  (Chase adds the `accountId`; never hard-code one). Tiles are
  `a[data-testid="commerce-tile"]`; `aria-label` ends "Add offer" or "Success
  Added". Pressing one adds the offer and moves to
  `#/dashboard/merchantOffers/offer-activated/<offerId>`, whose "Explore more
  offers" tiles have the same markup and must never be pressed, so go back and
  wait for the full list first. Tiles keep their places after going back; added
  offers only sort to the bottom on a fresh load. The left-hand filters ("Not
  added" etc.) aren't in the URL and reset on going back, so they can't drive the
  loop; the adapter clears them at the start. All Chase screens share one
  path, which is why `runStore` also compares the #route when reusing a tab.
