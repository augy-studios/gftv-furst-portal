// Shows every image on the page from a blob: URL instead of its real address.
//
// Markup, js/official-bar.js and the code that builds images in script give
// the address as data-src (and data-srcset for a choice of sizes) rather than
// src. startBlobImages fetches each address once, turns the bytes into an
// object URL and puts that in src, so the page, "Copy image address" and
// "Open image in new tab" only ever see blob:. See docs/hide-images-spec.md.
//
// - One MutationObserver on the body picks up images added later (list
//   redraws, pages of results, the calendar, dialogs, suggestions), so the
//   code that builds them only has to write data-src.
// - Each address is fetched once per page: a flag shown twenty times is one
//   request and one object URL. The object URLs are kept for the life of the
//   page, since the same picture keeps coming back as lists are redrawn.
// - A fetch that fails falls back to the plain address, so the image still
//   shows, and is not remembered, so the next image with it tries again.
// - An image marked loading="lazy" waits until it comes near the screen. One
//   inside an element marked data-load-together waits for that element
//   instead, and then loads with all the others in it (the photo strip, whose
//   photos slide in sideways faster than one could load on its own).
// - The fetch goes through the service worker like any other request, so
//   images it has saved still show offline.

// How near the screen a lazy image (or its group) has to come before it loads.
const NEAR_MARGIN = '800px';

// Address -> promise of its object URL.
const objectUrls = new Map();

// Images already handed over, so one that is moved round the page (the photo
// strip moves its photos) is not started twice.
const startedImages = new WeakSet();

// Groups (data-load-together) that have already come near the screen, so an
// image added to one later loads at once.
const nearGroups = new WeakSet();

// Watches lazy images and groups until they come near the screen. Stays null
// where IntersectionObserver is missing, and then everything loads at once.
let nearObserver = null;

// True once startBlobImages has run, so a second call does nothing.
let started = false;

// The object URL for an address, fetching it the first time it is asked for.
function objectUrlFor(address) {
  if (!objectUrls.has(address)) {
    const job = fetch(address, { credentials: 'same-origin' }).then(async (response) => {
      if (!response.ok) {
        throw new Error(`image ${response.status}`);
      }
      const bytes = await response.blob();
      return URL.createObjectURL(bytes);
    });
    // A failure is not remembered, so the next try fetches again.
    job.catch(() => {
      objectUrls.delete(address);
    });
    objectUrls.set(address, job);
  }
  return objectUrls.get(address);
}

// Shows an address in an image through a blob: URL. When the fetch fails, the
// plain address is used instead, so the image still shows. Returns a promise
// that settles once src is set.
export function setBlobSource(image, address) {
  return objectUrlFor(address).then(
    (objectUrl) => {
      image.src = objectUrl;
    },
    () => {
      image.src = address;
    }
  );
}

// The width of each candidate in a srcset of width descriptors
// ("/a.webp 256w, /b.webp 512w"), as { address, width } pairs.
function srcsetCandidates(srcset) {
  const candidates = [];
  srcset.split(',').forEach((entry) => {
    const parts = entry.trim().split(/\s+/);
    if (parts.length !== 2 || !parts[1].endsWith('w')) {
      return;
    }
    const width = parseInt(parts[1], 10);
    if (parts[0] !== '' && width > 0) {
      candidates.push({ address: parts[0], width });
    }
  });
  return candidates;
}

// Picks the address from a data-srcset the way the browser picks from a
// srcset: the smallest picture at least as wide as the image is drawn, in
// device pixels, or the widest there is. Falls back to data-src.
function chooseAddress(image) {
  const fallback = image.getAttribute('data-src');
  const srcset = image.getAttribute('data-srcset');
  if (srcset === null) {
    return fallback;
  }
  const candidates = srcsetCandidates(srcset);
  if (candidates.length === 0) {
    return fallback;
  }
  candidates.sort((first, second) => first.width - second.width);
  const needed = image.getBoundingClientRect().width * window.devicePixelRatio;
  let chosen = candidates[candidates.length - 1];
  if (needed > 0) {
    const bigEnough = candidates.find((candidate) => candidate.width >= needed);
    if (bigEnough !== undefined) {
      chosen = bigEnough;
    }
  }
  return chosen.address;
}

// Fetches an image's picture and shows it. data-src stays on until src is
// set, so the image stays hidden (see style.css) rather than showing its alt
// text for a moment.
function loadImage(image) {
  const address = chooseAddress(image);
  if (address === null) {
    return;
  }
  setBlobSource(image, address).then(() => {
    image.removeAttribute('data-src');
    image.removeAttribute('data-srcset');
  });
}

// The element whose coming near the screen loads this image: its
// data-load-together group, or the image itself.
function nearTarget(image) {
  const group = image.closest('[data-load-together]');
  if (group !== null) {
    return group;
  }
  return image;
}

// Loads an image now, or once it comes near the screen if it is lazy.
function startImage(image) {
  if (startedImages.has(image)) {
    return;
  }
  startedImages.add(image);
  if (image.getAttribute('loading') !== 'lazy' || nearObserver === null) {
    loadImage(image);
    return;
  }
  const target = nearTarget(image);
  if (nearGroups.has(target)) {
    loadImage(image);
    return;
  }
  nearObserver.observe(target);
}

// A watched image or group came near the screen: load what waits in it.
function onNear(entries) {
  entries.forEach((entry) => {
    if (!entry.isIntersecting) {
      return;
    }
    const target = entry.target;
    nearObserver.unobserve(target);
    if (target.tagName === 'IMG') {
      loadImage(target);
      return;
    }
    nearGroups.add(target);
    target.querySelectorAll('img[data-src]').forEach(loadImage);
  });
}

// Starts every image with a data-src in a part of the page (or the whole
// document): the root itself if it is one, and every one inside it.
export function hydrateImages(root) {
  if (root instanceof Element && root.matches('img[data-src]')) {
    startImage(root);
  }
  root.querySelectorAll('img[data-src]').forEach(startImage);
}

// Elements were added to the page: start the images among them.
function onMutations(records) {
  records.forEach((record) => {
    record.addedNodes.forEach((node) => {
      if (node.nodeType === Node.ELEMENT_NODE) {
        hydrateImages(node);
      }
    });
  });
}

// Shows every image on the page through blob: URLs, now and from then on.
// Each page's own script calls this once, as early as it can.
export function startBlobImages() {
  if (started) {
    return;
  }
  started = true;
  if ('IntersectionObserver' in window) {
    nearObserver = new IntersectionObserver(onNear, { rootMargin: NEAR_MARGIN });
  }
  hydrateImages(document);
  const observer = new MutationObserver(onMutations);
  observer.observe(document.body, { childList: true, subtree: true });
}
