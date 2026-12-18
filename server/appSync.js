// Keeps the festival app's event list the same as the Events list here. This panel is the source: an event added, changed, hidden or
// deleted here is added, changed or removed in the app, through the app's own admin API (its events-only login).
//
// Safety: events that exist only in the app are reported but never touched. The app refuses to delete an event people have booked;
// that shows up as an error here instead. Capacity, bookings and home-screen placement stay under the app's own admin.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db, items } from './db.js';
import { norm, isNight } from './validate.js';

// which app event each event here is, and which picture was last sent (the app stores its own copy of each poster)
db.exec(`
  CREATE TABLE IF NOT EXISTS app_links (
    item_id     TEXT PRIMARY KEY,
    app_id      TEXT NOT NULL UNIQUE,
    image_src   TEXT,                         -- the image here that image_url was made from
    image_url   TEXT,                         -- its copy in the app
    needs_close INTEGER NOT NULL DEFAULT 0    -- 1: just created in the app, its bookings still have to be closed
  );
`);
const q = {
  all: db.prepare('SELECT * FROM app_links'),
  get: db.prepare('SELECT * FROM app_links WHERE item_id = ?'),
  set: db.prepare(`INSERT INTO app_links (item_id, app_id, image_src, image_url) VALUES (?, ?, ?, ?)
    ON CONFLICT(item_id) DO UPDATE SET app_id = excluded.app_id, image_src = excluded.image_src, image_url = excluded.image_url`),
  needsClose: db.prepare('UPDATE app_links SET needs_close = ? WHERE item_id = ?'),
  del: db.prepare('DELETE FROM app_links WHERE item_id = ?'),
};
export const link = (itemId, appId, imageSrc = null, imageUrl = null) => q.set.run(itemId, appId, imageSrc, imageUrl);

const { url: APP, username, password, auto } = config.appSync;
export const syncStatus = () => ({ url: APP, canWrite: !!(APP && username && password), auto });

// ------------------------------------------------------------------------------------------------ the app's API
let token = null;
async function call(method, route, { body, auth = true, retry = true } = {}) {
  if (auth && !token) token = (await call('POST', '/api/v1/admin/login', { body: { username, password }, auth: false })).token;
  const form = body instanceof FormData;
  const res = await fetch(APP + route, {
    method, signal: AbortSignal.timeout(30_000),
    headers: { Accept: 'application/json', ...(auth ? { Authorization: `Bearer ${token}` } : {}), ...(body && !form ? { 'Content-Type': 'application/json' } : {}) },
    body: form ? body : body && JSON.stringify(body),
  });
  if (res.status === 401 && auth && retry) { token = null; return call(method, route, { body, auth, retry: false }); }   // the sign-in lasts 8 hours
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message || json.error || `The app answered ${res.status}`);
  return json.data;
}

/** Every event in the app. Signed in it is the live list; the public one can be a few seconds old. */
async function appEvents() {
  if (!syncStatus().canWrite) return call('GET', '/api/v1/events', { auth: false });
  const out = [];
  for (let page = 1; ; page++) {
    const r = await call('GET', `/api/v1/festival-admin/events?limit=500&page=${page}`);
    out.push(...r.events);
    if (page >= r.totalPages) return out;
  }
}

// ------------------------------------------------------------------------------------------------ what the app should hold
const CATEGORY = { concerts: 'concert', humourfest: 'comedy', imf: 'music' };   // the rest are "other" unless the event says
const iso = (date, time) => new Date(Date.parse(`${date}T${time}:00+05:30`) + (isNight(time) ? 86_400_000 : 0)).toISOString();   // fest times are IST
const isCloudinary = (s) => /^https:\/\/res\.cloudinary\.com\//.test(s ?? '');

/** The app's version of an event here, or { waiting: why } when the app cannot show it yet. */
function wanted(it, days, venues) {
  const d = it.data, day = days.get(d.day), venue = venues.get(d.venue);
  const missing = [!day && 'a day', !d.start && 'a start time', !d.end && 'an end time', !venue && 'a venue'].filter(Boolean);
  if (missing.length) return { waiting: `Needs ${missing.join(', ')}` };
  const { lat, lng } = venue;
  if (typeof lat !== 'number' || typeof lng !== 'number') return { waiting: `Venue "${venue.name}" needs its map position (Venues)` };
  return {
    fields: {
      name: d.category === 'concerts' ? `Concert - ${d.name}` : d.name,   // here a concert's name is just the headliner
      description: d.details ?? '',
      category: d.appCategory || CATEGORY[d.category] || 'other',
      venue: venue.name,
      coords: { lat, lng },
      startTime: iso(day.date, d.start),
      endTime: iso(day.date, d.end),
    },
    image: d.image ?? null,
  };
}

const same = (k, a, b) => (k === 'coords' ? a?.lat === b?.lat && a?.lng === b?.lng : k.endsWith('Time') ? Date.parse(a) === Date.parse(b) : (a ?? '') === (b ?? ''));

function buildPlan(remote) {
  const days = new Map(items.list('days').map((x) => [x.id, x.data])), venues = new Map(items.list('venues').map((x) => [x.id, x.data]));
  const links = new Map(q.all.all().map((l) => [l.item_id, l]));
  const byId = new Map(remote.map((e) => [String(e._id), e]));
  const taken = new Set([...links.values()].map((l) => l.app_id));
  const rows = [], local = items.list('events');

  for (const it of local) {
    const l = links.get(it.id);
    const base = { id: it.id, name: it.data.name };
    if (it.hidden) { if (l && byId.has(l.app_id)) rows.push({ ...base, action: 'remove', appId: l.app_id, note: 'Hidden here' }); continue; }
    const w = wanted(it, days, venues);
    // not linked yet: an app event of the same name is the same event, not a second one
    let app = l && byId.get(l.app_id);
    if (!l && w.fields) { app = remote.find((e) => !taken.has(String(e._id)) && norm(e.name) === norm(w.fields.name)); if (app) taken.add(String(app._id)); }
    const appId = app && String(app._id);
    if (w.waiting) { rows.push({ ...base, appId, action: 'wait', note: w.waiting }); continue; }
    const imageUrl = isCloudinary(w.image) ? w.image : l && l.image_src === w.image ? l.image_url : null;   // null: still to be uploaded
    const image = w.image && (!imageUrl || imageUrl !== app?.imageUrl) ? { src: w.image, url: imageUrl } : null;
    const changes = Object.fromEntries(Object.entries(w.fields).filter(([k, v]) => !app || !same(k, app[k], v)));
    const before = app && Object.fromEntries(Object.keys(changes).map((k) => [k, app[k]]));
    rows.push({ ...base, appId, fields: w.fields, changes, before, image, action: !app ? 'create' : image || Object.keys(changes).length ? 'update' : 'same' });
  }
  // deleted here: remove it from the app too
  const ids = new Set(local.map((it) => it.id));
  for (const l of links.values()) {
    if (!ids.has(l.item_id) && byId.has(l.app_id)) rows.push({ id: l.item_id, name: byId.get(l.app_id).name, action: 'remove', appId: l.app_id, note: 'Deleted here' });
  }
  const known = new Set(rows.map((r) => r.appId).filter(Boolean));
  return { rows, appOnly: remote.filter((e) => !known.has(String(e._id))).map((e) => ({ id: String(e._id), name: e.name })) };
}

/** Compares both lists without changing anything. */
export async function plan() {
  if (!APP) throw Object.assign(new Error('Set APP_API_URL in .env to connect the app'), { status: 400 });
  let remote;
  try { remote = await appEvents(); } catch (e) { throw Object.assign(new Error(`Could not read the app's events: ${e.message}`), { status: 400 }); }
  return { ...buildPlan(remote), status: syncStatus(), last };
}

// ------------------------------------------------------------------------------------------------ making the app match
async function uploadPoster(src) {
  if (!src.startsWith('/uploads/')) throw new Error('Upload the poster here instead of linking to it: the app only takes uploaded posters');
  const file = path.join(config.uploadsDir, path.basename(src));
  const ext = path.extname(file).slice(1).toLowerCase();
  const form = new FormData();
  form.append('folder', 'events');
  form.append('image', new Blob([fs.readFileSync(file)], { type: `image/${ext === 'jpg' ? 'jpeg' : ext}` }), path.basename(file));
  return (await call('POST', '/api/v1/festival-admin/upload-image', { body: form })).url;
}

async function apply(row) {
  if (row.action === 'remove') { await call('DELETE', `/api/v1/festival-admin/events/${row.appId}`); q.del.run(row.id); return; }
  const imageUrl = row.image ? row.image.url ?? await uploadPoster(row.image.src) : undefined;
  const src = items.get('events', row.id)?.data.image ?? null;
  let appId = row.appId;
  if (row.action === 'create') {
    const e = await call('POST', '/api/v1/coordinator/event', { body: { ...row.fields, imageUrl, capacity: 500, geofenceRadius: 100, forYou: !!imageUrl } });   // with a poster it may come up in the app's "Events for you"
    appId = String(e._id);
    link(row.id, appId, src, imageUrl ?? null);     // before anything else can fail, so a retry never adds it twice
    q.needsClose.run(1, row.id);
  } else {
    if (row.action === 'update') await call('PATCH', `/api/v1/festival-admin/events/${appId}`, { body: { ...row.changes, ...(imageUrl ? { imageUrl } : {}) } });
    link(row.id, appId, src, imageUrl ?? q.get.get(row.id)?.image_url ?? null);
  }
  // The app opens bookings on every new event. Entry is by pass, so close them straight away, like the events already there.
  if (q.get.get(row.id)?.needs_close) {
    await call('PATCH', `/api/v1/festival-admin/events/${appId}`, { body: { status: 'booking_closed' } });
    q.needsClose.run(0, row.id);
  }
}

let last = null;        // the result of the latest run, shown in the panel
let running = null;
/** Makes the app's list match this one. One event failing does not stop the others. Runs never overlap. */
export function syncNow() {
  if (!syncStatus().canWrite) return Promise.reject(Object.assign(new Error('Set APP_API_URL, APP_EVENTS_USERNAME and APP_EVENTS_PASSWORD in .env, then restart'), { status: 400 }));
  running ??= (async () => {
    const done = { create: 0, update: 0, remove: 0 }, errors = [];
    try {
      for (const row of buildPlan(await appEvents()).rows) {
        if (row.action === 'wait') continue;
        try { await apply(row); if (row.action in done) done[row.action]++; }
        catch (e) { errors.push({ name: row.name, error: e.message }); }
      }
    } catch (e) { errors.push({ name: 'The app', error: e.message }); }
    last = { at: new Date().toISOString(), ...done, errors };
    if (errors.length) console.error('[app sync]', errors);
    return last;
  })().finally(() => { running = null; });
  return running;
}

// After an edit: wait a moment so a burst of edits goes out as one run. A run already under way finishes first, then this one starts.
let timer = null;
export function contentChanged(collection) {
  if (!auto || !syncStatus().canWrite || !['events', 'days', 'venues'].includes(collection)) return;
  clearTimeout(timer);
  timer = setTimeout(async () => { await running; syncNow().catch((e) => console.error('[app sync]', e.message)); }, 2000);
}
