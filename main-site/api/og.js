// GET /api/og?id=<id>&v=<version>: one con's link preview card, a 1200 x 630
// PNG. The version changes whenever the card would change, so the image can be
// cached for a long time. Unknown cons and failures redirect to the site icon.
// See api/_lib/og-card.js.

import { route } from './_lib/http.js';
import { createCardHandler } from './_lib/og-card.js';

// The card route, reading the con from the database.
export default route('og', createCardHandler());
