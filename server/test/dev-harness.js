// Dev-only: boots the app against local stand-ins for Serper and Google (all simulated) plus a fake company site so the UI can be
// exercised end to end without API keys. Usage: node server/test/dev-harness.js  (then open http://localhost:3100)
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { startSite, startSerper, startGoogle } from './mocks.js';

const site = await startSite(), serper = await startSerper(), google = await startGoogle();
Object.assign(process.env, {
  SERPER_API_KEY: 'test-serper-key',
  DB_MEMORY: 'true', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ff-dev-')), APP_SECRET: 'dev', ALLOW_PRIVATE_HOSTS: 'true',
  SERPER_BASE: serper.url, GOOGLE_SHEETS_BASE: google.url + '/v4/spreadsheets', GOOGLE_TOKEN_URL: google.url + '/token',
  GOOGLE_USERINFO_URL: google.url + '/userinfo', GOOGLE_AUTH_URL: google.url + '/auth', PUBLIC_URL: 'http://localhost:3100',
  ADMIN_EMAIL: 'owner@example.com', ADMIN_PASSWORD: 'demo-password-123', SERPER_API_KEY: 'test-serper-key',
});
const { boot } = await import('../index.js');
const { port } = await boot({ port: 3100 });
console.log(`dev harness on http://localhost:${port}  login owner@example.com / demo-password-123`);
console.log(`mock company site: ${site.url}   mock google: ${google.url}`);
