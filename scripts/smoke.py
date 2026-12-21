"""Optional Playwright smoke test. Temporary profile and synthetic stores only."""
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
offers = [
    {"id": "other", "savings": 10, "description": "Shampoo"},
    {"id": "usual", "savings": 1, "description": "Acme Oat Milk", "upcs": ["12345678"]},
    {"id": "fuel", "savings": 0, "description": "4x Fuel Points"},
    {"id": "saved", "savings": 15, "addedToCard": True},
]
clips = []
albertsons_clips = []
galleries = []


def route_request(route):
    request = route.request
    if request.url.startswith("chrome-extension://"):
        return route.continue_()
    if request.url.startswith("https://www.target.com/c/top-deals/"):
        return route.fulfill(content_type="text/html", body="""<body><ul></ul><script>
          document.cookie = "visitorId=fixture";
          document.cookie = "fiatsCookie=DSI_1";
          window.actions = [];
          function bonus(id, label, action) {
            const li = document.createElement("li");
            li.innerHTML = '<a aria-label="Target Circle Bonus: discount" href="/pl/' + id +
              '">Target Circle</a><button aria-label="' + label + '">' + action + '</button>';
            const btn = li.querySelector("button");
            btn.onclick = () => {
              actions.push(id);
              btn.innerText = action === "Activate" ? "Activated" : "Applied in cart";
              btn.setAttribute("aria-label", btn.innerText + " " + label);
            };
            document.querySelector("ul").append(li);
          }
          const label = "Apply $20 off when you spend $100 on in-store or online purchase";
          bonus(1, label, "Apply $20 off");
          bonus(1, label, "Apply $20 off");
          bonus(2, "Applied in cart 20% off Fruit", "Applied in cart");
          bonus(3, "Apply $5 off Soap", "Apply $5 off");
          bonus(4, "Activate bonus", "Activate");
          bonus(5, "Apply $10 rewards balance", "Apply");
          bonus(6, "Activate trial", "Activate");
          </script>""")
    if request.url.startswith("https://redsky.target.com/"):
        return route.fulfill(headers={"Access-Control-Allow-Origin": "https://www.target.com",
                                      "Access-Control-Allow-Credentials": "true"},
                             json={"data": {"recommended_deals": {"deals": [
                                 {"circle_offer": {"id": 4, "offer_status": "active"}},
                                 {"circle_offer": {"id": 3, "offer_status": "active", "added": True}}
                             ]}}})
    if request.url == "https://www.albertsons.com/loyalty/coupons-deals":
        return route.fulfill(content_type="text/html", body="""<body>Coupons
          <script>window.AB = {userInfo:{SWY_SHOP_TOKEN:"fixture", branchId:1}}</script>""")
    if "/j4u/api/ecomgallery?" in request.url:
        galleries.append(request.url)
        rows = [{"offerId": idx, "title": f"Save ${idx}",
                 "status": "C" if str(idx) in albertsons_clips or idx == 4 else "U"}
                for idx in [1, 2, 2, 3, 4]]
        return route.fulfill(json={"offers": rows})
    if "/j4u/api/offers/clip?" in request.url:
        items = request.post_data_json["items"]
        assert [i["clipType"] for i in items] == ["C", "L"]
        albertsons_clips.append(items[0]["itemId"])
        return route.fulfill(json={"items": [{"status": 1}]})
    if request.url == "https://www.walgreens.com/offers/offers.jsp":
        return route.fulfill(content_type="text/html", body="""<body>
          <div>$2 off when you spend $30 <button id="clip1" aria-label="Clip coupon">Clip</button></div>
          <div>$5 off one item <button id="clip2" aria-label="Clip coupon">Clip</button></div>
          <div>$1 off <button id="clip3" aria-label="Clip coupon">Clip</button></div>
          <script>window.order = [];
          document.querySelectorAll('button').forEach(b => b.onclick = () => {
            order.push(b.id);
            if (order.length === 1) b.remove();
            else document.body.append("You reached the maximum number of coupons.");
          });</script>""")
    if request.url == "https://www.cvs.com/extracare/home":
        date = (datetime.now() + timedelta(days=1)).strftime("%m/%d/%Y")
        return route.fulfill(content_type="text/html", body=f"""<body>
          <div class="coupon-container-new-ui">$3 ExtraBucks Exp. {date} On card</div>""")
    if request.url == "https://www.dollargeneral.com/deals/coupons":
        return route.fulfill(content_type="text/html", body="""<body><main></main><script>
          window.clicks = [];
          for (const [id, tag] of [["one","Digital Coupon"],["one","Digital Coupon"],
              ["two","Digital Coupon"],["three","Rebate"],["four","Cash Back"],["five","Rewards"]]) {
            const card = document.createElement("div");
            card.dataset.offerId = id;
            card.innerHTML = '<p>' + tag + '</p>Save $' + (id === "two" ? 5 : 1)
              + '<button aria-label="Clip this deal">Clip Coupon</button>';
            card.querySelector("button").onclick = e => {
              clicks.push(id);
              e.target.setAttribute("aria-label", "See eligible items");
              e.target.innerText = "See eligible items";
            };
            document.querySelector("main").append(card);
          }
          </script>""")
    if request.url.endswith("/savings/cl/coupons/"):
        return route.fulfill(content_type="text/html", body="""<body>Coupons
          <script>fetch('/atlas/context', {headers: {'x-laf-object': 'mock'}})</script>""")
    if "/atlas/context" in request.url:
        return route.fulfill(json={})
    if "/v2/coupons?" in request.url:
        return route.fulfill(json={"data": {"coupons": offers}})
    if request.url.endswith("/v1/clip-unclip"):
        body = request.post_data_json
        assert body["action"] == "CLIP"
        clips.append(body["couponId"])
        return route.fulfill(json={})
    route.abort()


with sync_playwright() as pw, TemporaryDirectory() as profile:
    context = pw.chromium.launch_persistent_context(
        profile, channel="chromium", headless=True,
        args=[f"--load-extension={ROOT}", f"--disable-extensions-except={ROOT}",
              "--host-resolver-rules=MAP * ~NOTFOUND", "--no-proxy-server"],
    )
    try:
        context.route("**/*", route_request)
        worker = (context.service_workers or [context.wait_for_event("serviceworker")])[0]
        base = worker.url.rsplit("/", 1)[0]
        receipts = {str(i): {"id": str(i), "at": (datetime.now() - timedelta(hours=i)).isoformat(),
                             "items": [{"name": "Acme Oat Milk", "upc": "12345678", "qty": 1, "regular": 5, "price": i + 1}]} for i in [1, 2]}
        worker.evaluate("(receipts) => chrome.storage.local.set({purchases:{receipts}, settings:{acknowledged:true,enabled:{kroger:true}}})", receipts)
        store = context.new_page()
        store.goto("https://www.kroger.com/savings/cl/coupons/")
        popup = context.new_page()
        popup.goto(base + "/rebates.html")
        popup.locator("#compare").check()
        assert popup.evaluate("async () => (await chrome.storage.local.get('settings')).settings.priorities.compare")
        worker.evaluate("() => chrome.storage.local.set({rebates:{at:Date.now(), markdowns:{covered:2,centsOff:500}}})")
        popup.goto(base + "/popup.html")
        popup.locator("#receipt-savings").wait_for(timeout=4000)
        assert "$5 below regular" in popup.locator("#receipt-savings").inner_text()
        popup.locator(".priority summary").click()
        for option in ["fuel", "usual"]:
            popup.locator("#" + option).check()
            assert popup.evaluate("key => chrome.storage.local.get('settings').then(d => d.settings.priorities?.[key])", option)
        popup.locator("#run-all").click()
        popup.locator(".result.ok, .result.error, .result.partial").first.wait_for(timeout=15000)
        result = popup.evaluate("() => chrome.storage.local.get('results')")["results"]["kroger"]
        assert result["status"] == "ok" and result["clipped"] == 3, result
        assert clips == ["fuel", "usual", "other"], clips
        popup.goto(base + "/rebates.html")
        popup.locator("#stacks tbody tr").first.wait_for(timeout=4000)
        assert "Kroger" in popup.locator("#stacks").inner_text()
        assert "digital" not in result and len(result["matches"]) == 1
        popup.locator("#compare").uncheck()
        popup.locator("#stacks").wait_for(state="hidden", timeout=4000)
        popup.locator("#price-summary").click(timeout=4000)
        assert "$2" in popup.locator("#price-rows").inner_text()
        popup.locator("#price-search").fill("soap")
        assert "No products" in popup.locator("#price-rows").inner_text()
        albertsons = context.new_page()
        albertsons.goto("https://www.albertsons.com/loyalty/coupons-deals")
        popup.evaluate("""async () => {
          const {settings} = await chrome.storage.local.get('settings');
          settings.enabled = {albertsons:true};
          await chrome.storage.local.set({settings});
        }""")
        popup.goto(base + "/popup.html")
        popup.locator("#run-all").click()
        status = popup.locator("#stores .result")
        status.filter(has_text="Clipping").wait_for(timeout=8000)
        popup.evaluate("""() => {
          window.moves = 0;
          new MutationObserver(() => window.moves++).observe(document.getElementById('stores'), {childList:true});
        }""")
        status.filter(has_text="2 clipped").wait_for(timeout=8000)
        assert popup.evaluate("window.moves") == 0
        status.filter(has_text="Clipped 3 of 3").wait_for(timeout=8000)
        popup.locator("#run-all").click()
        status.filter(has_text="All 4 offers were already clipped").wait_for(timeout=8000)
        assert len(galleries) == 2 and albertsons_clips == ["3", "2", "1"]
        # Duplicate personalized tiles, an API overlap, rewards and enrollment.
        target = context.new_page()
        target.goto("https://www.target.com/c/top-deals/-/N-4xw74")
        popup.evaluate("""async () => {
          const {settings} = await chrome.storage.local.get('settings');
          settings.enabled = {target:true};
          await chrome.storage.local.set({settings});
        }""")
        popup.goto(base + "/popup.html")
        popup.locator("#run-all").click()
        status.filter(has_text="Clipped 2 of 2").wait_for(timeout=18000)
        result = popup.evaluate("() => chrome.storage.local.get('results')")["results"]["target"]
        assert result["savings"] == 20 and result["already"] == 2
        popup.locator("#run-all").click()
        status.filter(has_text="All 4 offers were already clipped").wait_for(timeout=8000)
        assert target.evaluate("window.actions") == [1, 4]
        # An optimistic Apply that reverts must not be counted or retried.
        target.evaluate("""() => {
          bonus(7, "Apply $8 off Apparel", "Apply $8 off");
          const btn = document.querySelector("li:last-child button");
          btn.addEventListener("click", () => setTimeout(() => {
            btn.innerText = "Apply $8 off";
            btn.setAttribute("aria-label", "Apply $8 off Apparel");
          }, 250));
        }""")
        popup.locator("#run-all").click()
        status.filter(has_text="didn't confirm a bonus").wait_for(timeout=12000)
        result = popup.evaluate("() => chrome.storage.local.get('results')")["results"]["target"]
        assert result["status"] == "partial" and result["clipped"] == result["savings"] == 0
        assert target.evaluate("window.actions") == [1, 4, 7]
        # Use the real page-driving lane and worker with synthetic pharmacy pages.
        wg = context.new_page()
        wg.goto("https://www.walgreens.com/offers/offers.jsp")
        cvs = context.new_page()
        cvs.goto("https://www.cvs.com/extracare/home")
        popup.evaluate("""async () => {
          const {settings} = await chrome.storage.local.get('settings');
          settings.enabled = {cvs:true, walgreens:true};
          await chrome.storage.local.set({settings});
        }""")
        popup.goto(base + "/popup.html")
        popup.locator("#run-all").click()
        popup.locator(".result.full").wait_for(timeout=25000)
        popup.locator("#expiring a").wait_for(timeout=20000)
        assert "ExtraBucks" in popup.locator("#expiring").inner_text()
        assert wg.evaluate("window.order") == ["clip2", "clip1"]
        assert "2 still unclipped" in popup.locator(".result.full").inner_text()
        # Development adapter has no manifest permissions. Inject only into
        # this local fixture after verifying the route handler served it.
        dg = context.new_page()
        dg.goto("https://www.dollargeneral.com/deals/coupons")
        assert dg.evaluate("Array.isArray(window.clicks)")
        dg.evaluate("""() => {
          window.addEventListener('gbc:sleep', e => window.dispatchEvent(
            new CustomEvent('gbc:wake', {detail: JSON.parse(e.detail).id})));
          window.addEventListener('gbc:done', e => window.done = JSON.parse(e.detail));
        }""")
        for script in ["runner.js", "dollargeneral.js"]:
            dg.add_script_tag(path=ROOT / "content" / script)
        dg.evaluate("window.dispatchEvent(new CustomEvent('gbc:run', {detail: '{}'}))")
        dg.wait_for_function("window.done", timeout=4000)
        assert dg.evaluate("window.done.status") == "ok", dg.evaluate("window.done")
        assert dg.evaluate("window.clicks") == ["two", "one"]
        dg.evaluate("""() => {
          document.querySelector('main').prepend('Access denied');
          window.done = null;
          window.dispatchEvent(new CustomEvent('gbc:run', {detail:'{}'}));
        }""")
        dg.wait_for_function("window.done", timeout=4000)
        assert dg.evaluate("window.done.status") == "blocked"
        assert dg.evaluate("window.clicks") == ["two", "one"]
        print("Offline Chromium passed", clips)
    finally:
        context.close()
