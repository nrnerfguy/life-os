// Built-in pages shown in the app window before the app loads: the splash page
// and the error page. Pure Node (no Electron), so they can be tested on their own.

function pageUrl(html) {
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

const PAGE_HEAD = `<!doctype html><html><head><meta charset="utf-8"><title>Life OS</title><style>
html,body{min-height:100%;margin:0}
body{box-sizing:border-box;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:48px;background:#f5f5f2;color:#111311;font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:560px;text-align:center}
.mark{width:38px;height:38px;margin:0 auto 18px;border-radius:50%;border:3px solid #dfe5df;border-top-color:#1f6b47;animation:spin .9s linear infinite}
h1{margin:0 0 10px;font-size:22px;font-weight:600;letter-spacing:-.01em}
p{margin:0;color:#5b615c;font-size:14px;line-height:1.5}
pre{margin:18px 0;padding:14px 16px;border-radius:10px;background:#fff;border:1px solid #e2e4df;color:#333834;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;text-align:left;white-space:pre-wrap;word-break:break-word;max-height:45vh;overflow:auto;-webkit-user-select:text;user-select:text}
h1,pre,p{-webkit-user-select:text;user-select:text}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion: reduce){.mark{animation:none}}
</style></head><body>`;

function splashUrl() {
  return pageUrl(
    PAGE_HEAD +
      `<div class="wrap"><div class="mark" aria-hidden="true"></div><h1>Life OS</h1>` +
      `<p id="status" role="status" aria-live="polite">Starting up…</p></div></body></html>`
  );
}

function errorPageUrl(title, message, hint) {
  return pageUrl(
    PAGE_HEAD +
      `<div class="wrap" role="alert"><h1>${esc(title)}</h1><pre>${esc(message)}</pre><p>${esc(hint)}</p></div></body></html>`
  );
}

module.exports = { splashUrl, errorPageUrl };
