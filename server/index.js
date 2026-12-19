import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { bootstrapAdmin } from './auth.js';
import { migrate } from './migrate.js';
import { startSync } from './appSync.js';
import { publicApi, authApi, adminApi } from './routes.js';

const app = express();
app.set('trust proxy', config.trustProxy);
app.disable('x-powered-by');
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },   // the website (another origin) shows the uploaded images
  contentSecurityPolicy: { directives: { 'img-src': ["'self'", 'data:', 'blob:', 'https:'] } },
}));
app.use(express.json({ limit: '200kb' }));
app.use(cookieParser());

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/public', publicApi);
app.use('/api/auth', authApi);
app.use('/api/admin', adminApi);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// uploaded images: long-cached (names are unique), and sandboxed so an SVG opened directly cannot run scripts
app.use('/uploads', (req, res, next) => {
  res.set({ 'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox", 'Access-Control-Allow-Origin': '*' });
  next();
}, express.static(config.uploadsDir, { immutable: true, maxAge: '365d', index: false, fallthrough: false }));

// the admin UI (built by `npm run build` into client/dist); any other path returns its index.html
const ui = path.join(config.root, 'client', 'dist');
if (fs.existsSync(ui)) {
  app.use(express.static(ui, { index: false, maxAge: '1h' }));
  app.get(/^(?!\/api\/|\/uploads\/).*/, (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(ui, 'index.html')));
} else {
  app.get('/', (req, res) => res.type('text').send('Admin UI not built. Run `npm run build`, or `npm run dev` for development.'));
}

// errors: JSON for the API, never a stack trace in production
app.use((err, req, res, next) => {
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : err.type === 'entity.too.large' ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status === 413 ? `File too large (max ${config.maxUploadMb} MB)` : status >= 500 && config.production ? 'Server error' : err.message });
});

migrate();
await bootstrapAdmin();
startSync();
app.listen(config.port, config.host, () => console.log(`[admin] listening on http://${config.host}:${config.port}`));
