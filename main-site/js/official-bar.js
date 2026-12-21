// GFTV official site banner, see gftv-official.md.
// Classic script, loaded synchronously as the first thing in <body>, so the
// bar is in the document before anything below it is parsed and nothing
// shifts. Permanent: there is no close control and nothing stored hides it.
// Only the expansion is remembered.
//
// The copy carries data-i18n keys and English as initial content, so the
// i18n runtime translates it on its first pass like any other markup.
//
// The flag image gives its address as data-src, not src: each page's script
// shows it from a blob: URL (js/blob-image.js), like every image on the site.
(function () {
  // The two things a site has to know about officialness live together.
  var OFFICIAL_DOMAINS = ["globalfurry.tv", "gftv.asia"];
  var TRUSTED_SITES_URL = "https://gftv.asia/trusted-sites";

  var STORAGE_KEY = "gftv-furst.officialBar";
  var MOTION_MILLISECONDS = 220;

  var domains = OFFICIAL_DOMAINS.join(" or ");

  var html =
    '<aside class="gov-bar" id="officialBar" aria-label="An official GFTV website" data-i18n-attr="aria-label:official.line-short">' +
      '<div class="gov-bar-inner">' +
        '<img class="gov-bar-mark" data-src="/gftv-flag.png" alt="" width="24" height="16">' +
        '<p class="gov-bar-line">' +
          '<span class="gov-bar-line-long" data-i18n="official.line">An official Global Furry Television website</span>' +
          '<span class="gov-bar-line-short" data-i18n="official.line-short">An official GFTV website</span>' +
        '</p>' +
        '<button type="button" class="gov-bar-toggle" id="officialBarToggle" aria-expanded="false" aria-controls="officialBarPanel">' +
          '<span data-i18n="official.toggle">How to identify</span>' +
          '<span data-icon="chevron-down" aria-hidden="true"></span>' +
        '</button>' +
      '</div>' +
      '<div class="gov-bar-panel" id="officialBarPanel" hidden>' +
        '<div class="gov-bar-panel-inner">' +
          '<div class="gov-bar-point">' +
            '<span data-icon="globe" aria-hidden="true"></span>' +
            '<div>' +
              '<p class="gov-bar-heading" data-i18n="official.domain-heading">Official GFTV sites end with ' + domains + '</p>' +
              '<p data-i18n="official.domain-body">Read the address from the end, at the last dot before the first single slash. A site ending in anything else is not GFTV, even if the name appears earlier in the address.</p>' +
              '<p><a href="' + TRUSTED_SITES_URL + '" data-i18n="official.trusted-link">The full list of official GFTV sites</a></p>' +
            '</div>' +
          '</div>' +
          '<div class="gov-bar-point">' +
            '<span data-icon="lock" aria-hidden="true"></span>' +
            '<div>' +
              '<p class="gov-bar-heading" data-i18n="official.secure-heading">Secure sites use HTTPS</p>' +
              '<p data-i18n="official.secure-body">Look for a padlock, or https:// at the start of the address. Only share personal details on an official site over a secure connection.</p>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</aside>';

  // Insert the bar right where this script tag sits, or at the top of the body
  // if the script tag cannot be found.
  var scriptElement = document.currentScript;
  if (scriptElement) {
    scriptElement.insertAdjacentHTML("afterend", html);
  } else {
    document.body.insertAdjacentHTML("afterbegin", html);
  }

  var toggleButton = document.getElementById("officialBarToggle");
  var panel = document.getElementById("officialBarPanel");
  var fallbackTimer = null;

  // Remembers whether the panel is open. Only the open state is stored.
  function remember(isOpen) {
    try {
      if (isOpen) {
        localStorage.setItem(STORAGE_KEY, "open");
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch (storageError) {
      /* storage unavailable, the bar still works */
    }
  }

  // Run callbackFunction once the height transition ends, or after a fallback
  // timer in case the event never fires (a zero-length transition, or a
  // browser that skips it). Only the latest request is kept, so quick double
  // clicks cannot run stale cleanups.
  var pendingListener = null;
  function settle(callbackFunction) {
    clearTimeout(fallbackTimer);
    if (pendingListener) {
      panel.removeEventListener("transitionend", pendingListener);
    }
    var isDone = false;
    function runOnce(event) {
      if (isDone) {
        return;
      }
      if (event && (event.target !== panel || event.propertyName !== "height")) {
        return;
      }
      isDone = true;
      pendingListener = null;
      panel.removeEventListener("transitionend", runOnce);
      clearTimeout(fallbackTimer);
      callbackFunction();
    }
    pendingListener = runOnce;
    panel.addEventListener("transitionend", runOnce);
    fallbackTimer = setTimeout(runOnce, MOTION_MILLISECONDS + 80);
  }

  // Opens the panel, animating its height from the current height (0 when
  // closed) to its full content height. Without animation it just shows it.
  function openPanel(shouldAnimate) {
    toggleButton.setAttribute("aria-expanded", "true");
    panel.hidden = false;
    if (!shouldAnimate) {
      panel.style.height = "";
      return;
    }
    var startHeight = 0;
    if (panel.style.height) {
      startHeight = panel.getBoundingClientRect().height;
    }
    panel.style.height = startHeight + "px";
    // Reading offsetHeight forces a layout so the transition has a start value.
    void panel.offsetHeight;
    panel.style.height = panel.scrollHeight + "px";
    settle(function () {
      panel.style.height = "";
    });
  }

  // Closes the panel by animating down to 0, then hides it for good.
  function closePanel() {
    toggleButton.setAttribute("aria-expanded", "false");
    panel.style.height = panel.getBoundingClientRect().height + "px";
    void panel.offsetHeight;
    panel.style.height = "0px";
    settle(function () {
      panel.hidden = true;
      panel.style.height = "";
    });
  }

  var wasOpen = false;
  try {
    wasOpen = localStorage.getItem(STORAGE_KEY) === "open";
  } catch (storageError) {
    /* storage unavailable: start closed */
  }
  if (wasOpen) {
    openPanel(false);
  }

  toggleButton.addEventListener("click", function () {
    var isOpen = toggleButton.getAttribute("aria-expanded") === "true";
    if (isOpen) {
      closePanel();
    } else {
      openPanel(true);
    }
    remember(!isOpen);
  });
})();
