// Translated text with links inside it, such as "please contact us at {email}."
// with the email address as a link. data-i18n cannot do this, since it sets
// textContent and would wipe the link out.
//
// Markup: the element names its key in data-linked-text and holds each link
// as a child with data-slot set to the placeholder's name. The page is written
// in English, so it reads properly before (or without) script:
//
//   <p data-linked-text="about.note-4">If we missed ... at
//     <a data-slot="email" href="mailto:hello@globalfurry.tv">hello@globalfurry.tv</a>.</p>
//
// Drawing puts the text of the current language round the same link elements,
// so a link's own data-i18n (for its words) keeps working.
//
// A link only some languages use (the Chinese note 4 also gives GFTV's
// mainland China email as {chinaEmail}) is written with the hidden attribute,
// so the English page does not show it. Drawing shows each link it places;
// links the current text does not use are left out until a language uses them.

import { t as translate, onChange } from '../assets/i18n/i18n.js';

const PLACEHOLDER = /\{(\w+)\}/g;

// Each element's link elements by slot name, kept from the first drawing, since
// a link the current language leaves out is no longer inside the element.
const slotsByElement = new WeakMap();

// The element's link elements by slot name, collected once from its markup.
function slotsOf(element) {
  if (!slotsByElement.has(element)) {
    const slots = new Map();
    element.querySelectorAll('[data-slot]').forEach((slot) => {
      slots.set(slot.getAttribute('data-slot'), slot);
    });
    slotsByElement.set(element, slots);
  }
  return slotsByElement.get(element);
}

// Draws one element: its key's text, with each {placeholder} replaced by the
// child link of the same slot name. A placeholder with no such child is left
// as written, the way translate() shows a missing value.
function drawLinkedText(element) {
  const slots = slotsOf(element);
  const parameters = {};
  for (const name of slots.keys()) {
    parameters[name] = `{${name}}`;
  }
  const text = translate(element.getAttribute('data-linked-text'), parameters);
  const nodes = [];
  let position = 0;
  for (const match of text.matchAll(PLACEHOLDER)) {
    if (match.index > position) {
      nodes.push(document.createTextNode(text.slice(position, match.index)));
    }
    if (slots.has(match[1])) {
      const slot = slots.get(match[1]);
      slot.hidden = false;
      nodes.push(slot);
    } else {
      nodes.push(document.createTextNode(match[0]));
    }
    position = match.index + match[0].length;
  }
  if (position < text.length) {
    nodes.push(document.createTextNode(text.slice(position)));
  }
  element.replaceChildren(...nodes);
}

// Draws every data-linked-text element under root.
export function drawAllLinkedText(root = document) {
  root.querySelectorAll('[data-linked-text]').forEach(drawLinkedText);
}

// Draws every data-linked-text element now and again on each language change.
export function initLinkedText() {
  drawAllLinkedText();
  onChange(() => drawAllLinkedText());
}
