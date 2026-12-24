/** Module registry. Each module exports { name, register(router, app), start?(app), stop?(app) }. */
import * as worlds from './worlds.js';
import * as organization from './organization.js';
import * as templates from './templates.js';
import * as entries from './entries.js';
import * as search from './search.js';
import * as dashboard from './dashboard.js';
import * as assets from './assets.js';
import * as relationships from './relationships.js';
import * as family from './family.js';
import * as dynasties from './dynasties.js';
import * as calendars from './calendars.js';
import * as events from './events.js';
import * as maps from './maps.js';
import * as backup from './backup.js';
import * as ai from './ai.js';
import * as aichat from './aichat.js';
import * as stories from './stories.js';
import * as importer from './importer.js';
import * as consistency from './consistency.js';
import * as exporter from './export.js';
import * as worldbook from './worldbook.js';
import * as site from './site.js';
import * as species from './species.js';
import * as versions from './versions.js';

export default [ai, aichat, stories, importer, consistency, exporter, worldbook, site, species, versions, worlds, organization, templates, entries, search, dashboard, assets, relationships, family, dynasties, calendars, events, maps, backup];
