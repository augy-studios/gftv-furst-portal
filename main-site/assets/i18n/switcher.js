// assets/i18n/switcher.js
// The language button (section 7) and modal (section 8) of
// i18n-retrofit-spec.md. The modal uses the site's shared dialog behaviour
// from js/ui.js: focus trap, inert background, scroll lock, Escape and
// backdrop to close.
import { translate, getLocale, getLocales, setLocale, onChange } from './i18n.js';
import { icon, flag } from '../../js/icons.js';
import { openModal, closeModal } from '../../js/ui.js';

const MODAL_ID = 'langModal';
let languageButton = null;

// The registry entry of the language in use (the first one if none matches).
function currentLanguage() {
  const allLanguages = getLocales();
  const match = allLanguages.find((language) => language.code === getLocale());
  if (match) {
    return match;
  }
  return allLanguages[0];
}

// Redraws the header button: globe, the language's own name, and its code.
function renderButton() {
  if (!languageButton) {
    return;
  }
  const language = currentLanguage();
  languageButton.innerHTML =
    `${icon('globe')}<span class="lang-name"></span><span class="lang-code"></span>`;
  // The visible name is the language's own name, never translated.
  languageButton.querySelector('.lang-name').textContent = language.name;
  languageButton.querySelector('.lang-code').textContent = language.code.toUpperCase();
  languageButton.setAttribute('aria-label', translate('a11y.language-switcher', { language: language.name }));
}

// Builds the language picker dialog (one row per language) and adds it to the
// page, hidden. Text is set through textContent so names can never become markup.
function buildModal() {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop sheet hidden';
  backdrop.id = MODAL_ID;
  backdrop.innerHTML = `
    <div class="modal glass-card" role="dialog" aria-modal="true" aria-labelledby="lang-title">
      <h2 id="lang-title" data-i18n="language.modal.title"></h2>
      <ul class="lang-list" role="listbox" aria-labelledby="lang-title"></ul>
      <button type="button" class="btn btn-block lang-close" data-i18n="common.close"></button>
    </div>`;
  backdrop.querySelector('#lang-title').textContent = translate('language.modal.title');
  backdrop.querySelector('.lang-close').textContent = translate('common.close');

  const languageList = backdrop.querySelector('.lang-list');
  for (const language of getLocales()) {
    const listItem = document.createElement('li');
    listItem.className = 'lang-option';
    listItem.setAttribute('role', 'option');
    listItem.setAttribute('data-locale', language.code);
    listItem.setAttribute('lang', language.code);
    listItem.setAttribute('dir', language.dir);
    listItem.tabIndex = -1;
    // The flag before the name; the name alone is what is read out and what
    // typing a letter matches.
    const label = document.createElement('span');
    label.className = 'lang-label';
    const flagMark = document.createElement('span');
    flagMark.className = 'lang-flag';
    flagMark.setAttribute('aria-hidden', 'true');
    flagMark.innerHTML = flag(language.flag);
    const nameElement = document.createElement('span');
    nameElement.textContent = language.name;
    label.append(flagMark, nameElement);
    const checkMark = document.createElement('span');
    checkMark.className = 'lang-check';
    checkMark.setAttribute('aria-hidden', 'true');
    checkMark.innerHTML = icon('check');
    listItem.append(label, checkMark);
    languageList.appendChild(listItem);
  }

  languageList.addEventListener('click', (event) => {
    const row = event.target.closest('.lang-option');
    if (row) {
      choose(row.getAttribute('data-locale'));
    }
  });
  languageList.addEventListener('keydown', handleListKey);
  backdrop.querySelector('.lang-close').addEventListener('click', () => closeModal(MODAL_ID));
  document.body.appendChild(backdrop);
  return backdrop;
}

// All language rows in the dialog.
function listRows() {
  return [...document.querySelectorAll(`#${MODAL_ID} .lang-option`)];
}

// Marks the row of the active language as selected and makes it the one tab stop.
function syncSelection() {
  const activeCode = getLocale();
  for (const row of listRows()) {
    const isSelected = row.getAttribute('data-locale') === activeCode;
    row.setAttribute('aria-selected', String(isSelected));
    if (isSelected) {
      row.tabIndex = 0;
    } else {
      row.tabIndex = -1;
    }
  }
}

// Moves keyboard focus to a row, wrapping around at both ends.
function focusRow(index) {
  const allRows = listRows();
  if (allRows.length === 0) {
    return;
  }
  const wrappedIndex = (index + allRows.length) % allRows.length;
  allRows.forEach((row, rowIndex) => {
    if (rowIndex === wrappedIndex) {
      row.tabIndex = 0;
    } else {
      row.tabIndex = -1;
    }
  });
  allRows[wrappedIndex].focus();
}

// Keyboard support for the list: arrows, Home, End, Enter or Space to pick,
// and typing a letter to jump to the next language starting with it.
function handleListKey(event) {
  const allRows = listRows();
  const focusedIndex = allRows.indexOf(document.activeElement);
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault();
      focusRow(focusedIndex + 1);
      break;
    case 'ArrowUp':
      event.preventDefault();
      focusRow(focusedIndex - 1);
      break;
    case 'Home':
      event.preventDefault();
      focusRow(0);
      break;
    case 'End':
      event.preventDefault();
      focusRow(allRows.length - 1);
      break;
    case 'Enter':
    case ' ':
      event.preventDefault();
      if (focusedIndex >= 0) {
        choose(allRows[focusedIndex].getAttribute('data-locale'));
      }
      break;
    default:
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const typedLetter = event.key.toLocaleLowerCase();
        for (let step = 1; step <= allRows.length; step += 1) {
          const candidateIndex = (focusedIndex + step) % allRows.length;
          const candidateName = allRows[candidateIndex].textContent.trim().toLocaleLowerCase();
          if (candidateName.startsWith(typedLetter)) {
            focusRow(candidateIndex);
            break;
          }
        }
      }
  }
}

// Switches to the chosen language and leaves the dialog open, so the visitor
// sees the page change and closes the dialog themselves. The tick moves to
// the chosen row, which keeps keyboard focus.
function choose(code) {
  if (code !== getLocale()) {
    setLocale(code);
  }
  syncSelection();
  const chosenRow = listRows().find((row) => row.getAttribute('data-locale') === code);
  if (chosenRow) {
    chosenRow.focus();
  }
}

// Opens the picker with focus on the language in use.
function openPicker() {
  syncSelection();
  const selectedRow = listRows().find((row) => row.getAttribute('aria-selected') === 'true');
  openModal(MODAL_ID, {
    initialFocus: selectedRow,
    onClose: () => {
      if (languageButton) {
        languageButton.setAttribute('aria-expanded', 'false');
      }
    },
  });
  languageButton.setAttribute('aria-expanded', 'true');
}

// Puts the language button into the given slot element and builds the dialog.
// Does nothing when the page has no slot.
export function mountSwitcher(slot) {
  if (!slot) {
    return;
  }
  languageButton = document.createElement('button');
  languageButton.type = 'button';
  languageButton.className = 'lang-btn';
  languageButton.setAttribute('aria-haspopup', 'dialog');
  languageButton.setAttribute('aria-expanded', 'false');
  languageButton.setAttribute('aria-controls', MODAL_ID);
  slot.replaceChildren(languageButton);
  renderButton();
  buildModal();
  languageButton.addEventListener('click', openPicker);
  onChange(() => {
    renderButton();
    syncSelection();
  });
}
