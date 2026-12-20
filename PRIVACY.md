# Privacy policy

*Last updated: December 20, 2026*

CouponSweep is a browser extension that clips digital coupons on store
websites you're already signed in to. It has no servers, no accounts, no
analytics and no tracking. This page lists everything it touches.

## What it doesn't do

- It never sees, asks for or stores your passwords. You sign in to each store
  yourself, the normal way.
- It doesn't collect, sell or share personal information.
- It doesn't send anything to the developers or to any third party.

## What it reads, and where that goes

**On store websites.** When you start a run, the extension works inside that
store's own page, in the session you're already signed in with. It reads what
the page needs to clip coupons (the list of offers, and for some stores the
store or club you shop at and the shopper token the page already holds) and
sends clip requests **only to that same store**, exactly as the store's own
Clip buttons would. On some stores it simply presses the store's own buttons.
None of this information leaves your browser except in those requests to the
store itself.

**On GitHub.** To tell you when a new version is out, the popup asks GitHub's
public API for the latest release of this project
(`api.github.com/repos/MrClumzy88/couponsweep/releases/latest`), at most
once every six hours. That request carries no personal data; like any web
request, GitHub sees your IP address. GitHub's privacy policy applies to it.
Copies installed from the Chrome Web Store update through Chrome and never
make this request.

## What it stores

Everything is kept in the extension's local storage (`chrome.storage.local`) on
your computer, and nowhere else:

- which stores you checked, pinned and the order you put them in;
- whether the daily run is turned on and your optional clipping priorities.
  If you enable repeat purchases, CouponSweep compares coupon text with
  saved receipt items locally. Only the order goes back to the store page.
  A store could infer preferences from that order. This never starts a receipt sync;
- if you turn on digital coupon comparisons, matching product barcodes,
  discount amounts and cutoff dates in each store's latest result. Comparisons
  disappear after at most 24 hours. Turning the option off clears these matches;
- for expiration reminders, the next detected expiration date, reward type and amount;
- each store's last result, for example "Clipped 145 of 145 new offers" and when it ran;
- for each run that clipped something: the store, when, how many coupons and
  their dollar value where the store shows one (for the popup's monthly
  total; entries older than about a year are deleted);
- whether to show a notification after the daily run;
- the latest release version seen on GitHub;
- only if you use **Find my rebates** (Ibotta): your in-store receipts from
  Albertsons-family sites for the last 120 days or so (date, store, items and
  regular and reduced prices where available; no card numbers), the Ibotta offers for your stores, and which of
  them match. CouponSweep reads your receipts from the store's own purchases
  page, using the sign-in that page already has, and keeps that sign-in only
  in the page's memory. Receipts are never sent to Ibotta, Checkout 51 or
  anyone else; CouponSweep only presses + on the matching offers on Ibotta's
  own page, and ticks matching offers on Checkout 51's upload page for you to
  submit. It reads Checkout 51's weekly offer list from checkout51.com and the
  printable coupon list coupons.com's own page loads (and clips matching
  ones there for you to print), and
  keeps which receipts you've ticked as scanned in Fetch.

Removing the extension deletes all of it.

## Permissions

| Permission | Why |
|---|---|
| Access to the supported store websites | To run on those stores' coupon pages and send clip requests to them. The extension does nothing on any other site. |
| `storage` | To remember your store choices and results on your computer. |
| `alarms` | For the optional "Run once a day" setting. |
| `notifications` | To show a summary when the daily run finishes. Shown by Chrome on your computer; nothing is sent anywhere. |

## Contact

Questions or concerns: open an issue at
https://github.com/MrClumzy88/couponsweep/issues.
