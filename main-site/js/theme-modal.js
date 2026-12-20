// The theme dialog: the header's theme button opens #themeModal, which holds
// the light / dark / time-based buttons and the colour theme swatches. Every
// page that has the dialog calls initThemeModal() once, after initTheme().
//
// Markup it expects (the spec's theme modal): #themeBtn, #themeModal, buttons
// .mode-btn[data-mode="light|dark|time"] (anywhere inside the modal),
// #modeNote, #swatchGrid. The swatches are drawn here from COLOR_THEMES.

import { t as translate, onChange } from '../assets/i18n/i18n.js';
import {
  COLOR_THEMES,
  applyColorTheme,
  applyMode,
  getStoredColorTheme,
  getStoredMode,
  getModePreference,
  LIGHT_FROM_HOUR,
  LIGHT_UNTIL_HOUR,
} from './theme.js';
import { icon } from './icons.js';
import { openModal } from './ui.js';

// Formats an hour of the day as HH:00 for the time based note.
function formatHour(hourOfDay) {
  return `${String(hourOfDay).padStart(2, '0')}:00`;
}

// The header button shows the mode the page is in, and says so to a screen
// reader, since the glyph alone does not.
function syncThemeButton() {
  const themeButton = document.getElementById('themeBtn');
  if (!themeButton) {
    return;
  }
  const mode = getStoredMode();
  let iconName = 'sun';
  if (mode === 'dark') {
    iconName = 'moon';
  }
  themeButton.innerHTML = icon(iconName);
  themeButton.setAttribute('aria-label', translate('theme.button', { mode: translate(`theme.mode.${mode}`) }));
}

// Bring the dialog in line with what is stored: the pressed mode button, the
// time-based note, the pressed swatch, and the header button.
function syncThemeModal() {
  const preference = getModePreference();
  const resolved = getStoredMode();
  const colorTheme = getStoredColorTheme();

  document.querySelectorAll('#themeModal .mode-btn[data-mode]').forEach((modeButton) => {
    const active = modeButton.dataset.mode === preference;
    modeButton.classList.toggle('active', active);
    modeButton.setAttribute('aria-pressed', String(active));
  });

  const note = document.getElementById('modeNote');
  if (note) {
    if (preference === 'time') {
      note.textContent = translate('theme.time-note', {
        from: formatHour(LIGHT_FROM_HOUR),
        until: formatHour(LIGHT_UNTIL_HOUR),
        mode: translate(`theme.mode.${resolved}`),
      });
      note.hidden = false;
    } else {
      note.hidden = true;
      note.textContent = '';
    }
  }

  document.querySelectorAll('#swatchGrid .swatch').forEach((swatch) => {
    const active = swatch.dataset.theme === colorTheme;
    swatch.classList.toggle('active', active);
    swatch.setAttribute('aria-pressed', String(active));
  });

  syncThemeButton();
}

// Built with the DOM and style.setProperty rather than an inline style
// attribute, which the Content-Security-Policy would refuse.
function buildSwatches() {
  const grid = document.getElementById('swatchGrid');
  if (!grid) {
    return;
  }
  grid.replaceChildren();
  for (const theme of COLOR_THEMES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'swatch';
    button.dataset.theme = theme.id;
    button.setAttribute('aria-pressed', 'false');
    button.style.setProperty('--swatch-color', theme.hex);
    const dot = document.createElement('span');
    dot.className = 'swatch-dot';
    dot.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.setAttribute('data-i18n', `theme.swatch.${theme.id}`);
    label.textContent = translate(`theme.swatch.${theme.id}`);
    button.append(dot, label);
    grid.appendChild(button);
  }
}

// Wires the theme dialog: draws the swatches, opens the dialog from the header
// button, applies picks at once, and redraws when the mode or language changes.
export function initThemeModal() {
  buildSwatches();

  const themeButton = document.getElementById('themeBtn');
  if (themeButton) {
    themeButton.addEventListener('click', () => {
      syncThemeModal();
      openModal('themeModal');
    });
  }

  // Picking a mode or a swatch applies at once and leaves the dialog open.
  const modal = document.getElementById('themeModal');
  if (modal) {
    modal.addEventListener('click', (event) => {
      const modeButton = event.target.closest('.mode-btn[data-mode]');
      if (modeButton) {
        applyMode(modeButton.dataset.mode);
        syncThemeModal();
        return;
      }
      const swatch = event.target.closest('.swatch');
      if (swatch) {
        applyColorTheme(swatch.dataset.theme);
        syncThemeModal();
      }
    });
  }

  // A tab left open across 09:00 or 18:00 redraws rather than showing the
  // answer from before dinner.
  document.addEventListener('gftv:modechange', syncThemeModal);
  onChange(syncThemeModal);
  syncThemeModal();
}
