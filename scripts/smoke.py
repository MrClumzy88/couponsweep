"""Optional Playwright smoke test. Temporary profile and synthetic stores only."""
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
offers = [
    {"id": "other", "savings": 10, "description": "Shampoo"},
    {"id": "usual", "savings": 1, "description": "Acme Oat Milk"},
    {"id": "fuel", "savings": 0, "description": "4x Fuel Points"},
    {"id": "saved", "savings": 15, "addedToCard": True},
]
clips = []


def route_request(route):
    request = route.request
    if request.url.startswith("chrome-extension://"):
        return route.continue_()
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
        popup.goto(base + "/popup.html")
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
        popup.locator("#price-summary").click(timeout=4000)
        assert "$2" in popup.locator("#price-rows").inner_text()
        popup.locator("#price-search").fill("soap")
        assert "No products" in popup.locator("#price-rows").inner_text()
        print("Offline Chromium passed", clips)
    finally:
        context.close()
