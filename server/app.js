import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildRouter } from './routes.js';
import { parseCookies, readToken } from './lib/auth.js';
import { handleCallback } from './lib/sheets.js';
import { PUBLIC_URL } from './lib/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.get('/healthz', (req, res) => res.json({ ok: true }));

  // Google OAuth redirect target (top-level GET carrying the session cookie)
  app.get('/api/google/callback', async (req, res) => {
    const userId = readToken(parseCookies(req.headers.cookie).ff_session);
    const back = (q) => res.redirect(`${PUBLIC_URL}/settings?${q}`);
    if (!userId) return res.redirect(`${PUBLIC_URL}/`);
    if (req.query.error) return back(`google=error&msg=${encodeURIComponent(String(req.query.error))}`);
    try {
      await handleCallback(String(req.query.code || ''), String(req.query.state || ''), userId);
      back('google=connected');
    } catch (e) { back(`google=error&msg=${encodeURIComponent(e.message)}`); }
  });

  app.use('/api', buildRouter());
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  const dist = path.resolve(here, '../web/dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { maxAge: '1h', index: false }));
    app.use((req, res, next) => (req.method === 'GET' ? res.sendFile(path.join(dist, 'index.html')) : next()));
  } else {
    app.get('/', (req, res) => res.type('text').send('API running. Build the web app with "npm run build" (or use "npm run dev:web" in development).'));
  }
  return app;
}
