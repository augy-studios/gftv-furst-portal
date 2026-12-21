// The "page not found" page (404.html): the shared wiring every page has (i18n,
// theme and its dialog, icons, dialogs, update bar, footer year) plus its own
// search box, which sends the visitor to the home page with the search filled
// in. Kept apart from app.js so this page does not load the list, calendar and
// alerts code.

import '../assets/i18n/boot.js';
import { initTheme } from './theme.js';
import { initThemeModal } from './theme-modal.js';
import { hydrateIcons } from './icons.js';
import { wireModals } from './ui.js';
import { initUpdateBar } from './update-bar.js';
import { startBlobImages } from './blob-image.js';

// The home page address that opens with this search filled in, scrolled to the
// Browse section (js/app.js reads ?q=, js/section-links.js handles #browse).
function homeSearchAddress(searchText) {
  return `/?q=${encodeURIComponent(searchText)}#browse`;
}

// The search box: a search goes to the home page with the text filled in. An
// empty search stays here and puts the cursor back in the box.
function wireSearch() {
  const form = document.getElementById('notFoundSearch');
  const input = document.getElementById('notFoundQuery');
  if (!form || !input) {
    return;
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const searchText = input.value.trim();
    if (searchText === '') {
      input.value = '';
      input.focus();
      return;
    }
    window.location.assign(homeSearchAddress(searchText));
  });
}

startBlobImages();
initTheme();
hydrateIcons();
wireModals();
initThemeModal();
initUpdateBar();
wireSearch();
const yearElement = document.getElementById('currentYear');
if (yearElement) {
  yearElement.textContent = String(new Date().getFullYear());
}
