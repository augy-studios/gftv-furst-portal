// The pre-paint script from gftv-theme.md section 3, rewritten for
// readability (same behaviour, same storage keys, same hours). It is a classic
// script loaded synchronously in <head> before the stylesheet. It behaves
// exactly as the inline version (it blocks first paint until both attributes
// are set); living in a file is what lets the Content-Security-Policy refuse
// inline scripts. Keep the key in step with APP_KEY in theme.js.
(function () {
  var storageKey = "gftv-furst";
  var mode = "light";
  var colorTheme = "classic";
  try {
    var storedMode = localStorage.getItem(storageKey + ".mode");
    if (storedMode) {
      mode = storedMode;
    }
    var storedColorTheme = localStorage.getItem(storageKey + ".colorTheme");
    if (storedColorTheme) {
      colorTheme = storedColorTheme;
    }
  } catch (storageError) {
    /* storage blocked: the defaults above stay */
  }

  // Time based mode. Resolved here rather than in theme.js because theme.js
  // runs after first paint, and an evening reader would otherwise watch a
  // white page turn dark. Keep the two hours in step with LIGHT_FROM_HOUR
  // and LIGHT_UNTIL_HOUR in theme.js.
  if (mode === "time") {
    var hour = new Date().getHours();
    if (hour >= 9 && hour < 18) {
      mode = "light";
    } else {
      mode = "dark";
    }
    document.documentElement.setAttribute("data-mode-preference", "time");
  }

  // data-mode is only ever light or dark, so an unknown stored value falls
  // back rather than leaving the page unstyled.
  if (mode !== "dark") {
    mode = "light";
  }
  if (colorTheme !== "hello") {
    colorTheme = "classic";
  }
  document.documentElement.setAttribute("data-mode", mode);
  document.documentElement.setAttribute("data-color-theme", colorTheme);
})();
