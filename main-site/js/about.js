// The About page (about.html, served at /about): GFTV's notes on FURST and the
// advisory on how FURST labels Taiwan. It needs the shared wiring every page
// has (i18n, theme and its dialog, icons, dialogs, update bar, footer year),
// the text with links in it (js/linked-text.js), and the section links, so a
// link to /about#taiwan lands on the advisory and the address is then tidied.
// Kept apart from app.js so this page does not load the list, calendar and
// alerts code.

import '../assets/i18n/boot.js';
import { initTheme } from './theme.js';
import { initThemeModal } from './theme-modal.js';
import { hydrateIcons } from './icons.js';
import { wireModals } from './ui.js';
import { initUpdateBar } from './update-bar.js';
import { initSectionLinks } from './section-links.js';
import { initLinkedText } from './linked-text.js';
import { startBlobImages } from './blob-image.js';

startBlobImages();
initTheme();
hydrateIcons();
wireModals();
initThemeModal();
initUpdateBar();
initLinkedText();
initSectionLinks();
const yearElement = document.getElementById('currentYear');
if (yearElement) {
  yearElement.textContent = String(new Date().getFullYear());
}
