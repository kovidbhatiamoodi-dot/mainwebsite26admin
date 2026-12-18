// Calls to the admin API. Writes carry X-Admin: 1 (the server refuses writes without it: CSRF protection).
export class ApiError extends Error {
  constructor(message, status, errors, body) { super(message); this.status = status; this.errors = errors; this.body = body; }
}

async function call(method, url, body) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (method !== 'GET') opts.headers['X-Admin'] = '1';
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(url, opts);
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/api/auth/')) window.dispatchEvent(new Event('admin:signed-out'));
  if (!res.ok) throw new ApiError(json.error || `Request failed (${res.status})`, res.status, json.errors, json);
  return json;
}

export const api = {
  me: () => call('GET', '/api/auth/me'),
  login: (email, password) => call('POST', '/api/auth/login', { email, password }),
  logout: () => call('POST', '/api/auth/logout'),
  changePassword: (current, next) => call('POST', '/api/auth/password', { current, next }),
  schema: () => call('GET', '/api/admin/schema'),
  stats: () => call('GET', '/api/admin/stats'),
  list: (c) => call('GET', `/api/admin/c/${c}`),
  create: (c, data, hidden) => call('POST', `/api/admin/c/${c}`, { data, hidden }),
  update: (c, id, data, hidden) => call('PUT', `/api/admin/c/${c}/${id}`, { data, hidden }),
  setHidden: (c, id, hidden) => call('PATCH', `/api/admin/c/${c}/${id}`, { hidden }),
  remove: (c, id) => call('DELETE', `/api/admin/c/${c}/${id}`),
  importExcel: (c, file, dryRun) => { const f = new FormData(); f.append('file', file); return call('POST', `/api/admin/c/${c}/import${dryRun ? '?dryRun=1' : ''}`, f); },
  reorder: (c, ids) => call('POST', `/api/admin/c/${c}/reorder`, { ids }),
  upload: (file) => { const f = new FormData(); f.append('file', file); return call('POST', '/api/admin/upload', f); },
  appPlan: () => call('GET', '/api/admin/app-sync'),
  appSync: () => call('POST', '/api/admin/app-sync'),
  users: () => call('GET', '/api/admin/users'),
  addUser: (u) => call('POST', '/api/admin/users', u),
  removeUser: (id) => call('DELETE', `/api/admin/users/${id}`),
};

/** Whether a field applies to the item being edited (mirrors the server's showIf rule). */
export const shown = (field, data) => !field.showIf || Object.entries(field.showIf).every(([k, want]) => (Array.isArray(want) ? want : [want]).includes(data[k] ?? ''));

/** "19:30" -> "7:30 PM". */
export const fmtTime = (hhmm) => { if (!hhmm) return ''; const [h, m] = hhmm.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
