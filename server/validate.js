// Checks an item against its collection's schema. Returns { data } (cleaned: unknown fields dropped, fields hidden by showIf dropped)
// or { errors: { field: message } }.
import { COLLECTIONS } from './schema.js';
import { items } from './db.js';

const MAX_TEXT = 300, MAX_LONG = 5000, MAX_LIST = 30;
const isUrl = (s) => /^https?:\/\/[^\s]+$/i.test(s) || /^\/[^\s/][^\s]*$/.test(s);   // absolute http(s), or a path on this server (uploads)
const isImageRef = (s) => isUrl(s);

/** Whether a field applies to this item (its showIf matches). */
export function shown(field, data) {
  if (!field.showIf) return true;
  return Object.entries(field.showIf).every(([k, want]) => (Array.isArray(want) ? want : [want]).includes(data[k] ?? ''));
}

/** How values are compared for `unique` and for matching names in Excel imports: case, accents and extra spaces ignored. */
export const norm = (v) => String(v ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Times are "HH:MM" on the event's festival day, and a festival day runs until 6 AM: 00:30 on Dec 21 is the night of the 21st. */
export const isNight = (t) => !!t && t < '06:00';
/** The time with its hours counting on past midnight (00:30 -> "24:30"), so times of one festival day compare and draw in order. */
export const festTime = (t) => (isNight(t) ? `${Number(t.slice(0, 2)) + 24}${t.slice(2)}` : t);

/** `selfId`: the item being edited (it may keep its own unique values). `pending`: items about to be created in the same import. */
export function validate(collection, input, selfId = null, pending = []) {
  const schema = COLLECTIONS[collection];
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const data = {}, errors = {};

  // selects first, so showIf (which usually depends on a select) sees the final value
  const entries = Object.entries(schema.fields).sort(([, a], [, b]) => (b.type === 'select') - (a.type === 'select'));
  for (const [key, f] of entries) {
    if (!shown(f, { ...data, ...pick(src, schema) })) continue;
    let v = src[key];
    if (typeof v === 'string') v = v.trim();
    const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
    if (empty) {
      if (f.required) errors[key] = `${f.label} is required`;
      else if (f.type === 'select' && f.default !== undefined) data[key] = f.default;
      continue;
    }
    switch (f.type) {
      case 'text': case 'textarea':
        if (typeof v !== 'string') { errors[key] = 'Must be text'; break; }
        if (v.length > (f.type === 'text' ? MAX_TEXT : MAX_LONG)) { errors[key] = 'Too long'; break; }
        data[key] = v; break;
      case 'number': {
        const n = typeof v === 'number' ? v : Number(v);
        if (!Number.isFinite(n)) errors[key] = 'Must be a number'; else data[key] = n;
        break;
      }
      case 'url':
        if (typeof v !== 'string' || !isUrl(v)) errors[key] = 'Must be a link starting with https://'; else data[key] = v;
        break;
      case 'image':
        if (typeof v !== 'string' || !isImageRef(v)) errors[key] = 'Upload an image or paste an https:// link'; else data[key] = v;
        break;
      case 'date':
        if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) errors[key] = 'Must be a date (YYYY-MM-DD)'; else data[key] = v;
        break;
      case 'time':
        if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) errors[key] = 'Must be a time like 19:30'; else data[key] = v;
        break;
      case 'select':
        if (!f.options.some((o) => o.value === v)) errors[key] = 'Pick one of the options'; else data[key] = v;
        break;
      case 'list': {
        const list = (Array.isArray(v) ? v : [v]).map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean);
        if (list.length > MAX_LIST || list.some((s) => s.length > MAX_TEXT)) errors[key] = 'Too many or too long entries'; else if (list.length) data[key] = list;
        else if (f.required) errors[key] = `${f.label} is required`;
        break;
      }
      case 'ref':
        if (typeof v !== 'string' || !items.exists(f.collection, v)) errors[key] = `Pick an existing ${COLLECTIONS[f.collection].singular.toLowerCase()}`; else data[key] = v;
        break;
      default:
        errors[key] = 'Unknown field type';
    }
  }
  // cross-field rule: an event cannot end before it starts
  if (data.start && data.end && festTime(data.end) <= festTime(data.start) && schema.fields.start?.type === 'time') errors.end = 'Must be after the start time (times before 6 AM count as that night)';
  // unique fields: no other item may have the same value
  for (const [key, f] of Object.entries(schema.fields)) {
    if (!f.unique || data[key] === undefined || errors[key]) continue;
    const clash = [...items.list(collection).filter((it) => it.id !== selfId).map((it) => it.data), ...pending].some((d) => norm(d[key]) === norm(data[key]));
    if (clash) errors[key] = `Another ${schema.singular.toLowerCase()} already has this ${f.label.toLowerCase()}`;
  }
  return Object.keys(errors).length ? { errors } : { data };
}

// the select values of the input, cleaned (used to evaluate showIf before the selects themselves are stored)
function pick(src, schema) {
  const out = {};
  for (const [k, f] of Object.entries(schema.fields)) if (f.type === 'select' && typeof src[k] === 'string') out[k] = src[k].trim() || (f.default ?? '');
  return out;
}

/** Items in other collections that point at this one (blocks deleting a venue still used by the schedule, etc.). */
export function referencesTo(collection, id) {
  const found = [];
  for (const [name, c] of Object.entries(COLLECTIONS)) {
    const keys = Object.entries(c.fields).filter(([, f]) => f.type === 'ref' && f.collection === collection).map(([k]) => k);
    if (!keys.length) continue;
    const n = items.list(name).filter((it) => keys.some((k) => it.data[k] === id)).length;
    if (n) found.push({ collection: name, label: c.label, count: n });
  }
  return found;
}
