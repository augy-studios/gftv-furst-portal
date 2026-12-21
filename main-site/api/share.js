// GET /con/<id> (vercel.json rewrites it here as /api/share?id=<id>): the home
// page with that con's title, description and card image in its <head>, so a
// shared link shows a preview of the con. The browser opens the con's dialog
// from the address, as before. See api/_lib/share.js.

import { route } from './_lib/http.js';
import { createShareHandler } from './_lib/share.js';

// The share page route, reading the con from the database.
export default route('share', createShareHandler());
