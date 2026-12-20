// The privacy notice: text only, so it needs just the shared wiring (i18n, theme dialog,
// icons, dialogs, update bar). Kept apart from app.js so this page doesn't load the
// list, calendar and alerts code.

import '../assets/i18n/boot.js';
import { t as translate, onChange } from '../assets/i18n/i18n.js';
import * as theme from './theme.js';
import { icon, hydrateIcons } from './icons.js';
import { openModal, wireModals } from './ui.js';
import { initUpdateBar } from './update-bar.js';

const hour = (h) => `${String(h).padStart(2, '0')}:00`;

function syncThemeModal() {
  const preference = theme.getModePreference();
  const resolved = theme.getStoredMode();
  const colorTheme = theme.getStoredColorTheme();
  document.querySelectorAll('#modeToggle .mode-btn').forEach((b) => {
    const on = b.dataset.mode === preference;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const note = document.getElementById('modeNote');
  if (note) {
    if (preference === 'time') {
      note.textContent = translate('theme.time-note', {
        from: hour(theme.LIGHT_FROM_HOUR), until: hour(theme.LIGHT_UNTIL_HOUR), mode: translate(`theme.mode.${resolved}`),
      });
      note.hidden = false;
    } else {
      note.hidden = true;
      note.textContent = '';
    }
  }
  document.querySelectorAll('#swatchGrid .swatch').forEach((s) => {
    const on = s.dataset.theme === colorTheme;
    s.classList.toggle('active', on);
    s.setAttribute('aria-pressed', String(on));
  });
  const button = document.getElementById('themeBtn');
  if (button) {
    button.innerHTML = icon(resolved === 'dark' ? 'moon' : 'sun');
    button.setAttribute('aria-label', translate('theme.button', { mode: translate(`theme.mode.${resolved}`) }));
  }
}

// Built with the DOM and style.setProperty: an inline style attribute would be refused by the CSP.
function buildSwatches() {
  const grid = document.getElementById('swatchGrid');
  if (!grid) return;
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
  document.getElementById('themeBtn')?.addEventListener('click', () => { syncThemeModal(); openModal('themeModal'); });
  document.getElementById('modeToggle')?.addEventListener('click', (event) => {
    const b = event.target.closest('.mode-btn');
    if (!b) return;
    theme.applyMode(b.dataset.mode);
    syncThemeModal();
  });
  document.getElementById('swatchGrid')?.addEventListener('click', (event) => {
    const s = event.target.closest('.swatch');
    if (!s) return;
    theme.applyColorTheme(s.dataset.theme);
    syncThemeModal();
  });
  document.addEventListener('gftv:modechange', syncThemeModal);
  onChange(syncThemeModal);
  syncThemeModal();
}

theme.initTheme();
hydrateIcons();
wireModals();
wireTheme();
initUpdateBar();
const year = document.getElementById('currentYear');
if (year) year.textContent = String(new Date().getFullYear());
