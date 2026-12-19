import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;

export const config = {
  root,
  production: env.NODE_ENV === 'production',
  port: Number(env.PORT) || 4000,
  host: env.HOST || '127.0.0.1',                                   // behind nginx: listen on localhost only
  dataDir: path.resolve(root, env.DATA_DIR || 'data'),             // the SQLite database lives here
  uploadsDir: path.resolve(root, env.UPLOADS_DIR || 'uploads'),
  publicUrl: (env.PUBLIC_URL || '').replace(/\/+$/, ''),           // e.g. https://admin.moodi.org: used to make upload links absolute
  // Origins allowed to read the public API from a browser. '*' (the default) is fine: it is read-only public content.
  corsOrigins: (env.CORS_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean),
  maxUploadMb: Number(env.MAX_UPLOAD_MB) || 5,
  sessionDays: Number(env.SESSION_DAYS) || 7,
  trustProxy: env.TRUST_PROXY ?? 'loopback',                       // nginx on the same droplet
  // The festival app, whose events are kept the same as these (server/appSync.js). Without the login it is only compared, never changed.
  appSync: {
    url: (env.APP_API_URL || '').replace(/\/+$/, ''), username: env.APP_EVENTS_USERNAME || '', password: env.APP_EVENTS_PASSWORD || '',
    auto: env.APP_SYNC === 'auto',                                 // auto: the two lists are kept the same by themselves
    seconds: Math.max(10, Number(env.APP_SYNC_SECONDS) || 30),     // how often to look for edits made in the app's admin
  },
  bootstrapAdmin: env.ADMIN_EMAIL && env.ADMIN_PASSWORD ? { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD } : null,
};
