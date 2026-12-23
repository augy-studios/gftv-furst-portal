// What is liquid glass here: the bars, the dropdowns, the toast and the
// dialogs. The cards are content, so they stay plain. js/glass-page.js draws it.

import { startGlass } from './glass-page.js';

startGlass({
  lens: [
    '.site-header',
    '.month-heading',
    '.offline-banner',
    '.picker-panel',
    '.suggest-panel',
    '.toast',
    '.modal',
  ],
});
