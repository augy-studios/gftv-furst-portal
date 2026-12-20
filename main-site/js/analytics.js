// Google Analytics, on public pages only: the home page, public link pages
// and the 404. Never on sign-up, sign-in, the editor or the admin dashboard,
// where people type passwords and codes. A file rather than an inline
// snippet, so the Content-Security-Policy can refuse inline scripts.
if (!window.dataLayer) {
  window.dataLayer = [];
}
// The standard Google tag helper: it must push the special `arguments` object,
// not an array, which is what Google's script expects.
function gtag() { window.dataLayer.push(arguments); }
gtag('js', new Date());
gtag('config', 'G-FMCYFTFPEL');
