// Keeps the events here and in the festival app the same, whichever admin they are edited in. A run compares three things for every
// event: this panel, the app, and how both looked after the last run. What changed here goes to the app, what changed in the app comes
// here; when the same field changed in both, the later edit wins. Runs follow every save here and repeat every APP_SYNC_SECONDS.
//
// An event added in one place is added in the other. Deleted or hidden here: deleted in the app (which refuses while people have booked
// it). Deleted in the app: hidden here, so it can be shown again. Capacity, bookings and home-screen placement stay the app's own.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db, items } from './db.js';
import { norm, isNight, validate } from './validate.js';

// which app event each event here is, how both looked after the last run, and which picture here the app's poster was made from
db.exec(`
  CREATE TABLE IF NOT EXISTS app_links (
    item_id     TEXT PRIMARY KEY,
    app_id      TEXT NOT NULL UNIQUE,
    image_src   TEXT,
    image_url   TEXT,
    needs_close INTEGER NOT NULL DEFAULT 0    -- 1: just created in the app, its bookings still have to be closed
  );
`);
if (!db.pragma('table_info(app_links)').some((c) => c.name === 'synced')) db.exec('ALTER TABLE app_links ADD COLUMN synced TEXT');   // JSON; null: never run
const q = {
  all: db.prepare('SELECT * FROM app_links'),
  get: db.prepare('SELECT * FROM app_links WHERE item_id = ?'),
  set: db.prepare(`INSERT INTO app_links (item_id, app_id, image_src, image_url, synced) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(item_id) DO UPDATE SET app_id = excluded.app_id, image_src = excluded.image_src, image_url = excluded.image_url, synced = excluded.synced`),
  needsClose: db.prepare('UPDATE app_links SET needs_close = ? WHERE item_id = ?'),
  del: db.prepare('DELETE FROM app_links WHERE item_id = ?'),
};
export const link = (itemId, appId, imageSrc = null, imageUrl = null, synced = null) => q.set.run(itemId, appId, imageSrc, imageUrl, synced && JSON.stringify(synced));

const { url: APP, username, password, auto, seconds } = config.appSync;
export const syncStatus = () => ({ url: APP, canWrite: !!(APP && username && password), auto });

// ------------------------------------------------------------------------------------------------ the app's API
let token = null, loginBlockedUntil = 0;
async function call(method, route, { body, auth = true, retry = true } = {}) {
  if (auth && !token) {
    // a wrong login is not tried again and again: the app locks the address out after five
    if (Date.now() < loginBlockedUntil) throw new Error('The app refused the events login. Check APP_EVENTS_USERNAME and APP_EVENTS_PASSWORD.');
    try { token = (await call('POST', '/api/v1/admin/login', { body: { username, password }, auth: false })).token; }
    catch (e) { if (e.status === 401 || e.status === 429) loginBlockedUntil = Date.now() + 15 * 60_000; throw e; }
  }
  const form = body instanceof FormData;
  const res = await fetch(APP + route, {
    method, signal: AbortSignal.timeout(30_000),
    headers: { Accept: 'application/json', ...(auth ? { Authorization: `Bearer ${token}` } : {}), ...(body && !form ? { 'Content-Type': 'application/json' } : {}) },
    body: form ? body : body && JSON.stringify(body),
  });
  if (res.status === 401 && auth && retry) { token = null; return call(method, route, { body, auth, retry: false }); }   // the sign-in lasts 8 hours
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.message || json.error || `The app answered ${res.status}`), { status: res.status });
  return json.data;
}

/** Every event in the app. Signed in it is the live list; the public one can be a few seconds old. */
async function appEvents() {
  if (!syncStatus().canWrite) return call('GET', '/api/v1/events', { auth: false });
  const out = [];
  for (let page = 1; ; page++) {
    const r = await call('GET', `/api/v1/festival-admin/events?limit=500&page=${page}`);
    if (!Array.isArray(r?.events)) throw new Error('The app sent an unexpected answer');
    out.push(...r.events);
    if (page >= r.totalPages) return out;
  }
}

// ------------------------------------------------------------------------------------------------ an event here <-> in the app
const CATEGORY = { concerts: 'concert', humourfest: 'comedy', imf: 'music' };   // the rest are "other" unless the event says
const CONCERT = 'Concert - ';                                                   // here a concert's name is just the headliner
const FIELDS = ['name', 'description', 'category', 'venue', 'coords', 'startTime', 'endTime'];
const IST = 5.5 * 36e5, SIX_HOURS = 6 * 36e5;
const iso = (date, time) => new Date(Date.parse(`${date}T${time}:00+05:30`) + (isNight(time) ? 864e5 : 0)).toISOString();
const clock = (t) => new Date(Date.parse(t) + IST).toISOString().slice(11, 16);
const festDate = (t) => new Date(Date.parse(t) + IST - SIX_HOURS).toISOString().slice(0, 10);   // a festival day runs until 6 AM
const isCloudinary = (s) => /^https:\/\/res\.cloudinary\.com\//.test(s ?? '');
const same = (k, a, b) => (k === 'coords' ? a?.lat === b?.lat && a?.lng === b?.lng : k.endsWith('Time') ? Date.parse(a) === Date.parse(b) : (a ?? '') === (b ?? ''));
const appName = (d) => (d.category === 'concerts' ? CONCERT + d.name : d.name);
const snapshot = (e) => Object.fromEntries([...FIELDS.map((k) => [k, k === 'coords' ? { lat: e.coords?.lat, lng: e.coords?.lng } : e[k]]), ['imageUrl', e.imageUrl ?? null]]);

/** The app's version of an event here, or { waiting: why } when the app cannot show it yet. */
function wanted(d, days, venues) {
  const day = days.get(d.day), venue = venues.get(d.venue);
  const missing = [!day && 'a day', !d.start && 'a start time', !d.end && 'an end time', !venue && 'a venue'].filter(Boolean);
  if (missing.length) return { waiting: `Needs ${missing.join(', ')}` };
  const { lat, lng } = venue;
  if (typeof lat !== 'number' || typeof lng !== 'number') return { waiting: `Venue "${venue.name}" needs its map position (Venues)` };
  return { fields: { name: appName(d), description: d.details ?? '', category: d.appCategory || CATEGORY[d.category] || 'other', venue: venue.name, coords: { lat, lng }, startTime: iso(day.date, d.start), endTime: iso(day.date, d.end) } };
}

const byPrefix = [[/^humourfest\b/i, 'humourfest'], [/^world fiesta\b/i, 'world-fiesta'], [/^international music festival\b/i, 'imf'], [/workshop/i, 'workshops']];
const guessCategory = (e) => byPrefix.find(([re]) => re.test(e.name))?.[1] ?? ({ concert: 'concerts', comedy: 'humourfest', music: 'imf' }[e.category] ?? 'proshows');

/** Puts some of the app event's fields into this event's data (adding its venue if it is new here). */
function fromApp(data, e, fields) {
  const d = { ...data }, has = (k) => fields.includes(k);
  if (has('name')) d.name = d.category === 'concerts' && e.name.startsWith(CONCERT) ? e.name.slice(CONCERT.length) : e.name;
  if (has('description')) d.details = e.description ?? '';
  if (has('category')) d.appCategory = e.category === (CATEGORY[d.category] || 'other') ? '' : e.category;
  if (has('venue')) {
    let v = items.list('venues').find((x) => norm(x.data.name) === norm(e.venue));
    if (!v) v = items.create('venues', { name: e.venue, lat: e.coords.lat, lng: e.coords.lng }, { user: 'app admin' });
    else if (typeof v.data.lat !== 'number') items.update('venues', v.id, { ...v.data, lat: e.coords.lat, lng: e.coords.lng }, { user: 'app admin' });
    d.venue = v.id;
  } else if (has('coords')) {           // the pin was moved: the venue's own position
    const v = items.get('venues', d.venue);
    if (v) items.update('venues', v.id, { ...v.data, lat: e.coords.lat, lng: e.coords.lng }, { user: 'app admin' });
  }
  if (has('startTime') || has('endTime')) {
    const start = has('startTime') || !d.start ? e.startTime : iso(items.get('days', d.day).data.date, d.start);
    const end = has('endTime') || !d.end ? e.endTime : iso(items.get('days', d.day).data.date, d.end);
    if (festDate(start) !== festDate(end)) throw new Error('In the app it runs past 6 AM into another day, which the website cannot show');
    const day = items.list('days').find((x) => x.data.date === festDate(start));
    if (!day) throw new Error(`In the app it is on ${festDate(start)}, which is not under Festival days`);
    Object.assign(d, { day: day.id, start: clock(start), end: clock(end) });
  }
  if (has('imageUrl')) d.image = e.imageUrl ?? '';
  return d;
}

// ------------------------------------------------------------------------------------------------ what differs, and which way it goes
function buildPlan(remote) {
  const days = new Map(items.list('days').map((x) => [x.id, x.data])), venues = new Map(items.list('venues').map((x) => [x.id, x.data]));
  const links = new Map(q.all.all().map((l) => [l.item_id, l]));
  const byId = new Map(remote.map((e) => [String(e._id), e]));
  const taken = new Set([...links.values()].map((l) => l.app_id));
  const rows = [], local = items.list('events');

  for (const it of local) {
    const l = links.get(it.id), d = it.data;
    const base = { id: it.id, name: d.name };
    if (it.hidden) { if (l && byId.has(l.app_id)) rows.push({ ...base, action: 'remove', appId: l.app_id, note: 'Hidden here' }); continue; }
    let app = l && byId.get(l.app_id);
    if (l?.synced && !app) { rows.push({ ...base, action: 'hide', appId: l.app_id, note: 'Deleted in the app' }); continue; }
    // not linked yet: an app event of the same name is the same event, not a second one
    if (!l) { app = remote.find((e) => !taken.has(String(e._id)) && norm(e.name) === norm(appName(d))); if (app) taken.add(String(app._id)); }
    const appId = app && String(app._id), w = wanted(d, days, venues);
    if (w.waiting) {
      // someone completed it in the app: take the missing details from there
      if (app && !l) rows.push({ ...base, appId, app, action: 'update', push: {}, pull: [...FIELDS, ...(app.imageUrl ? ['imageUrl'] : [])] });
      else rows.push({ ...base, appId, action: 'wait', note: w.waiting });
      continue;
    }
    const want = w.fields, src = d.image ?? null, snap = l?.synced ? JSON.parse(l.synced) : null;
    const url = !src ? null : isCloudinary(src) ? src : l && l.image_src === src ? l.image_url : undefined;   // undefined: still to be uploaded
    if (!app) { rows.push({ ...base, action: 'create', push: want, pull: [], image: src ? { src, url } : null }); continue; }

    const newerHere = Date.parse(it.updatedAt) >= Date.parse(app.updatedAt ?? 0);
    const push = {}, pull = [];
    for (const k of FIELDS) {
      if (same(k, want[k], app[k])) continue;
      const here = !snap || !same(k, want[k], snap[k]), there = snap && !same(k, app[k], snap[k]);
      if (here && (!there || newerHere)) push[k] = want[k]; else pull.push(k);
    }
    if (pull.includes('venue')) delete push.coords;                          // a venue brings its own position
    if ('venue' in push && pull.includes('coords')) { pull.splice(pull.indexOf('coords'), 1); push.coords = want.coords; }
    let image = null;
    const appImg = app.imageUrl ?? null;
    if (url === undefined || url !== appImg) {
      const here = !snap ? !!src : src !== (l.image_src ?? null), there = snap && appImg !== (snap.imageUrl ?? null);
      if (here && (!there || newerHere)) image = { src, url }; else if (snap || appImg) pull.push('imageUrl');
    }
    rows.push({ ...base, appId, app, push, pull, image, action: image || pull.length || Object.keys(push).length ? 'update' : 'same' });
  }
  // deleted here: remove it from the app too
  const ids = new Set(local.map((it) => it.id));
  for (const l of links.values()) {
    if (ids.has(l.item_id)) continue;
    if (byId.has(l.app_id)) rows.push({ id: l.item_id, name: byId.get(l.app_id).name, action: 'remove', appId: l.app_id, note: 'Deleted here' });
  }
  // added in the app: add it here
  const known = new Set(rows.map((r) => r.appId).filter(Boolean));
  for (const e of remote) if (!known.has(String(e._id))) rows.push({ id: `app-${e._id}`, name: e.name, appId: String(e._id), app: e, action: 'import' });

  // many events vanishing from the app at once looks like a fault, not like someone deleting them
  const gone = rows.filter((r) => r.action === 'hide').length;
  if (gone > Math.max(5, links.size * 0.2)) throw new Error(`${gone} events are suddenly missing in the app, so nothing was changed. Check the app's events.`);
  return rows;
}

/** Compares both lists without changing anything. */
export async function plan() {
  if (!APP) throw Object.assign(new Error('Set APP_API_URL in .env to connect the app'), { status: 400 });
  let rows;
  try { rows = buildPlan(await appEvents()); } catch (e) { throw Object.assign(new Error(`Could not compare with the app: ${e.message}`), { status: 400 }); }
  const view = ({ app, ...r }) => ({ ...r, ...(r.push && app ? { before: Object.fromEntries(Object.keys(r.push).map((k) => [k, app[k]])) } : {}), ...(r.action === 'import' ? { startTime: app.startTime, venue: app.venue } : {}) });
  return { rows: rows.map(view), status: syncStatus(), last };
}

// ------------------------------------------------------------------------------------------------ making them the same
async function uploadPoster(src) {
  if (!src.startsWith('/uploads/')) throw new Error('Upload the poster here instead of linking to it: the app only takes uploaded posters');
  const file = path.join(config.uploadsDir, path.basename(src));
  const ext = path.extname(file).slice(1).toLowerCase();
  const form = new FormData();
  form.append('folder', 'events');
  form.append('image', new Blob([fs.readFileSync(file)], { type: `image/${ext === 'jpg' ? 'jpeg' : ext}` }), path.basename(file));
  return (await call('POST', '/api/v1/festival-admin/upload-image', { body: form })).url;
}

/** Saves the app's fields here. All or nothing: a problem leaves the event (and the venues) as they were. */
const pullInto = db.transaction((itemId, base, e, fields) => {
  const { data, errors } = validate('events', fromApp(base, e, fields), itemId);
  if (errors) throw new Error(`From the app: ${Object.values(errors).join(', ')}`);
  return itemId ? items.update('events', itemId, data, { user: 'app admin' }) : items.create('events', data, { user: 'app admin' });
});

async function apply(row) {
  if (row.action === 'remove') { await call('DELETE', `/api/v1/festival-admin/events/${row.appId}`); q.del.run(row.id); return; }
  if (row.action === 'hide') { items.update('events', row.id, items.get('events', row.id).data, { hidden: true, user: 'app admin' }); q.del.run(row.id); return; }
  if (row.action === 'import') {
    const it = pullInto(null, { category: guessCategory(row.app) }, row.app, [...FIELDS, 'imageUrl']);
    link(it.id, row.appId, it.data.image ?? null, row.app.imageUrl ?? null, snapshot(row.app));
    return;
  }
  let { appId, app } = row;
  if (row.pull.length) pullInto(row.id, items.get('events', row.id).data, app, row.pull);
  const imageUrl = row.image ? (row.image.src ? row.image.url ?? await uploadPoster(row.image.src) : null) : undefined;
  // the picture here that the app's poster now matches (one changed here meanwhile is left for the next run)
  const src = row.image ? row.image.src : row.pull.includes('imageUrl') ? app.imageUrl ?? null : q.get.get(row.id)?.image_src ?? items.get('events', row.id)?.data.image ?? null;
  if (row.action === 'create') {
    app = await call('POST', '/api/v1/coordinator/event', { body: { ...row.push, imageUrl, capacity: 500, geofenceRadius: 100, forYou: !!imageUrl } });   // with a poster it may come up in "Events for you"
    appId = String(app._id);
    link(row.id, appId, src, app.imageUrl ?? null, snapshot(app));     // before anything else can fail, so a retry never adds it twice
    q.needsClose.run(1, row.id);
  } else if (Object.keys(row.push).length || imageUrl !== undefined) {
    app = await call('PATCH', `/api/v1/festival-admin/events/${appId}`, { body: { ...row.push, ...(imageUrl !== undefined ? { imageUrl } : {}) } });
  }
  link(row.id, appId, src, app.imageUrl ?? null, snapshot(app));
  // The app opens bookings on every new event. Entry is by pass, so close them straight away, like the events already there.
  if (q.get.get(row.id).needs_close) {
    await call('PATCH', `/api/v1/festival-admin/events/${appId}`, { body: { status: 'booking_closed' } });
    q.needsClose.run(0, row.id);
  }
}

let last = null;        // the latest run that did something or failed, shown in the panel
let running = null, lastErrors = '';
/** Makes both lists the same. One event failing does not stop the others. Runs never overlap. */
export function syncNow() {
  if (!syncStatus().canWrite) return Promise.reject(Object.assign(new Error('Set APP_API_URL, APP_EVENTS_USERNAME and APP_EVENTS_PASSWORD in .env, then restart'), { status: 400 }));
  running ??= (async () => {
    const done = { create: 0, update: 0, remove: 0, import: 0, hide: 0 }, errors = [];
    try {
      for (const row of buildPlan(await appEvents())) {
        if (row.action === 'wait') continue;
        try { await apply(row); if (row.action in done) done[row.action]++; }
        catch (e) { errors.push({ name: row.name, error: e.message }); }
      }
    } catch (e) { errors.push({ name: 'The app', error: e.message }); }
    const result = { at: new Date().toISOString(), ...done, errors };
    if (Object.values(done).some(Boolean)) console.log('[app sync]', JSON.stringify(done));
    if (errors.length && JSON.stringify(errors) !== lastErrors) console.error('[app sync]', errors);   // a lasting problem is logged once
    if (errors.length || lastErrors || !last || Object.values(done).some(Boolean)) last = result;
    lastErrors = errors.length ? JSON.stringify(errors) : '';
    return result;
  })().finally(() => { running = null; });
  return running;
}

// After an edit here: wait a moment so a burst of edits goes out as one run. A run already under way finishes first, then this one starts.
const on = () => auto && syncStatus().canWrite;
let timer = null;
export function contentChanged(collection) {
  if (!on() || !['events', 'days', 'venues'].includes(collection)) return;
  clearTimeout(timer);
  timer = setTimeout(async () => { await running; syncNow().catch(() => {}); }, 2000);
}
/** Looks for edits made in the app's admin, over and over. */
export function startSync() {
  if (on()) setInterval(() => { if (!running) syncNow().catch(() => {}); }, seconds * 1000).unref();
}
