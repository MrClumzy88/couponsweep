// A closable note in the page's bottom-right corner, for the isolated-world
// helpers that fill something in for the user to check (content/checkout51.js,
// content/couponscom.js). Loaded before them in manifest.json.

window.__gbcNote ??= (title, text) => {
  const note = document.createElement("div");
  note.style.cssText =
    "position:fixed;right:16px;bottom:16px;z-index:2147483647;width:300px;background:#1d2430;color:#eef2f6;" +
    "border-radius:12px;padding:14px 16px;font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.35)";
  const head = Object.assign(document.createElement("div"), { textContent: title });
  head.style.cssText = "font-weight:600;margin-bottom:6px";
  const body = Object.assign(document.createElement("div"), { textContent: text });
  const close = Object.assign(document.createElement("button"), { textContent: "Close", onclick: () => note.remove() });
  close.style.cssText = "margin-top:10px;background:#475569;color:#fff;border:0;border-radius:6px;padding:5px 12px;cursor:pointer;font:inherit";
  note.append(head, body, close);
  document.body.append(note);
};
