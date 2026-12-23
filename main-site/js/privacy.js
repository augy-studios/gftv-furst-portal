// The privacy notice: text only, so it needs just the shared wiring (i18n, theme dialog,
// icons, dialogs, update bar). Kept apart from app.js so this page doesn't load the
// list, calendar and alerts code.

import '../assets/i18n/boot.js';
import { t as translate, onChange } from '../assets/i18n/i18n.js';
import * as theme from './theme.js';
import { icon, hydrateIcons } from './icons.js';
import { openModal, wireModals } from './ui.js';
import { initUpdateBar } from './update-bar.js';
import { initSectionLinks } from './section-links.js';
import { startBlobImages } from './blob-image.js';

// 9 becomes "09:00".
function formatHour(hourNumber) {
  return `${String(hourNumber).padStart(2, '0')}:00`;
}

// Marks the one active option in a group of toggle buttons and keeps aria-pressed in step.
function markActive(elements, isActiveFor) {
  elements.forEach((element) => {
    const isActive = isActiveFor(element);
    element.classList.toggle('active', isActive);
    element.setAttribute('aria-pressed', String(isActive));
  });
}

// Brings the theme dialog (mode buttons, colour swatches, note, header button) in line
// with the current settings. Runs whenever the dialog opens or a setting changes.
function syncThemeModal() {
  const preference = theme.getModePreference();
  const resolved = theme.getStoredMode();
  const colorTheme = theme.getStoredColorTheme();
  markActive(document.querySelectorAll('#modeToggle .mode-btn'), (button) => button.dataset.mode === preference);
  const note = document.getElementById('modeNote');
  if (note) {
    if (preference === 'time') {
      note.textContent = translate('theme.time-note', {
        from: formatHour(theme.LIGHT_FROM_HOUR), until: formatHour(theme.LIGHT_UNTIL_HOUR), mode: translate(`theme.mode.${resolved}`),
      });
      note.hidden = false;
    } else {
      note.hidden = true;
      note.textContent = '';
    }
  }
  markActive(document.querySelectorAll('#swatchGrid .swatch'), (swatch) => swatch.dataset.theme === colorTheme);
  const themeButton = document.getElementById('themeBtn');
  if (themeButton) {
    let iconName = 'sun';
    if (resolved === 'dark') {
      iconName = 'moon';
    }
    themeButton.innerHTML = icon(iconName);
    themeButton.setAttribute('aria-label', translate('theme.button', { mode: translate(`theme.mode.${resolved}`) }));
  }
}

// Built with the DOM and style.setProperty: an inline style attribute would be refused by the CSP.
function buildSwatches() {
  const grid = document.getElementById('swatchGrid');
  if (!grid) {
    return;
  }
  grid.replaceChildren();
  for (const item of theme.COLOR_THEMES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'swatch';
    button.dataset.theme = item.id;
    button.setAttribute('aria-pressed', 'false');
    button.style.setProperty('--swatch-color', item.hex);
    const dot = document.createElement('span');
    dot.className = 'swatch-dot';
    dot.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.setAttribute('data-i18n', `theme.swatch.${item.id}`);
    label.textContent = translate(`theme.swatch.${item.id}`);
    button.append(dot, label);
    grid.appendChild(button);
  }
}

// The shared theme dialog wiring, unless the foundation exports its own.
function wireTheme() {
  if (typeof theme.initThemeModal === 'function') {
    theme.initThemeModal();
    return;
  }
  buildSwatches();
  const themeButton = document.getElementById('themeBtn');
  if (themeButton) {
    themeButton.addEventListener('click', () => {
      syncThemeModal();
      openModal('themeModal');
    });
  }
  const modeToggle = document.getElementById('modeToggle');
  if (modeToggle) {
    modeToggle.addEventListener('click', (event) => {
      const modeButton = event.target.closest('.mode-btn[data-mode]');
      if (!modeButton) {
        return;
      }
      theme.applyMode(modeButton.dataset.mode);
      syncThemeModal();
    });
  }
  const swatchGrid = document.getElementById('swatchGrid');
  if (swatchGrid) {
    swatchGrid.addEventListener('click', (event) => {
      const swatch = event.target.closest('.swatch');
      if (!swatch) {
        return;
      }
      theme.applyColorTheme(swatch.dataset.theme);
      syncThemeModal();
    });
  }
  document.addEventListener('gftv:modechange', syncThemeModal);
  onChange(syncThemeModal);
  syncThemeModal();
}

startBlobImages();
theme.initTheme();
hydrateIcons();
wireModals();
wireTheme();
initUpdateBar();
initSectionLinks();
const yearElement = document.getElementById('currentYear');
if (yearElement) {
  yearElement.textContent = String(new Date().getFullYear());
}
