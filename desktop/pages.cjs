// Built-in pages shown in the app window before the app loads: the splash page
// and the error page. Pure Node (no Electron), so they can be tested on their own.

function pageUrl(html) {
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

const LEAF_MARK =
  `<svg width="27" height="27" viewBox="0 0 24 24" aria-hidden="true">` +
  `<path d="M4.3 19.9C6.6 11.9 11.5 6.5 19.9 4.1c.2 8.7-3.9 14.5-12.1 16.2-1.3.3-2.4.2-3.5-.4Z" fill="#1f6b47"/>` +
  `<path d="M4.9 19.3C7.7 14.6 10.9 10.7 15.2 7.7" fill="none" stroke="#ffffff" stroke-width="1.25" stroke-linecap="round"/>` +
  `<path d="M4.6 19.6 2.7 21.4" stroke="#1f6b47" stroke-width="1.7" stroke-linecap="round"/>` +
  `</svg>`;

function brandHtml(cls = '') {
  return (
    `<div class="brand${cls ? ' ' + cls : ''}">${LEAF_MARK}` +
    `<span><em>Life</em> OS</span></div>`
  );
}

const PAGE_HEAD = `<!doctype html><html><head><meta charset="utf-8"><title>Life OS</title><style>
html,body{min-height:100%;margin:0}
body{box-sizing:border-box;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:48px;background:#f5f5f2;color:#111311;font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:560px;text-align:center}
.brand{display:flex;justify-content:center;align-items:center;gap:10px;margin:0 0 26px;color:#111311;font-family:"Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif;font-size:27px;font-weight:500;line-height:1;letter-spacing:-.02em}
.brand svg{display:block;flex:none}
.brand em{font-style:italic;font-weight:470;letter-spacing:-.012em}
.brand.small{font-size:20px;margin-bottom:20px}
.brand.small svg{width:20px;height:20px}
.load{display:inline-flex;align-items:center;gap:9px}
.spin{width:13px;height:13px;flex:none;border-radius:50%;border:2px solid #dfe5df;border-top-color:#1f6b47;animation:spin .9s linear infinite}
h1{margin:0 0 10px;font-size:22px;font-weight:600;letter-spacing:-.01em}
p{margin:0;color:#5b615c;font-size:14px;line-height:1.5}
pre{margin:18px 0;padding:14px 16px;border-radius:10px;background:#fff;border:1px solid #e2e4df;color:#333834;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;text-align:left;white-space:pre-wrap;word-break:break-word;max-height:45vh;overflow:auto;-webkit-user-select:text;user-select:text}
h1,pre,p{-webkit-user-select:text;user-select:text}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion: reduce){.spin{animation:none}}
</style></head><body>`;

function splashUrl() {
  return pageUrl(
    PAGE_HEAD +
      `<div class="wrap">${brandHtml()}` +
      `<div class="load"><span class="spin" aria-hidden="true"></span>` +
      `<p id="status" role="status" aria-live="polite">Starting up…</p></div></div></body></html>`
  );
}

function errorPageUrl(title, message, hint) {
  return pageUrl(
    PAGE_HEAD +
      `<div class="wrap" role="alert">${brandHtml('small')}<h1>${esc(title)}</h1>` +
      `<pre>${esc(message)}</pre><p>${esc(hint)}</p></div></body></html>`
  );
}

module.exports = { splashUrl, errorPageUrl };
