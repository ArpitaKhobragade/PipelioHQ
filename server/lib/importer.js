import { parse } from 'csv-parse/sync';
import readXlsxFile from 'read-excel-file/node';
import { normalizeWebsite, chunk } from './util.js';
import { query } from './db.js';
import { logActivity } from './discovery.js';

export async function rowsFromFile(file) {
  const name = (file.originalname || '').toLowerCase();
  if (/\.xlsx$/.test(name)) return readXlsxFile(file.buffer).then((rows) => rows.map((r) => r.map((c) => (c === null || c === undefined ? '' : String(c)))));
  if (/\.xls$/.test(name)) throw new Error('Legacy .xls files are not supported. Save the file as .xlsx or .csv.');
  const text = file.buffer.toString('utf8').replace(/^\uFEFF/, '');
  const delimiter = name.endsWith('.tsv') ? '\t' : [',', ';', '\t'].sort((a, b) => text.split(b).length - text.split(a).length)[0];
  return parse(text, { delimiter, relax_column_count: true, skip_empty_lines: true, relax_quotes: true });
}

export function urlsFromRows(rows) {
  if (!rows.length) return [];
  const looksUrl = (v) => !!normalizeWebsite(v) && /[a-z0-9-]+\.[a-z]{2,}/i.test(String(v));
  const header = rows[0].map((h) => String(h).trim().toLowerCase());
  let col = header.findIndex((h) => /^(website|web site|url|domain|site|company website|company url|link)s?$/.test(h));
  let start = 1;
  if (col < 0) {
    start = 0;
    const width = Math.max(...rows.slice(0, 50).map((r) => r.length));
    let best = -1, bestN = 0;
    for (let c = 0; c < width; c++) {
      const n = rows.slice(0, 200).filter((r) => looksUrl(r[c])).length;
      if (n > bestN) { best = c; bestN = n; }
    }
    col = best;
  }
  if (col < 0) return [];
  return rows.slice(start).map((r) => r[col]).filter(Boolean);
}

export async function importUrls(rawList) {
  const seen = new Set();
  const valid = [];
  const invalid = [];
  let dupInInput = 0;
  for (const raw of rawList) {
    const n = normalizeWebsite(raw);
    if (!n) { if (String(raw).trim()) invalid.push(String(raw).trim().slice(0, 200)); continue; }
    if (seen.has(n.domain)) { dupInInput++; continue; }
    seen.add(n.domain);
    valid.push(n);
  }
  let added = 0;
  for (const part of chunk(valid, 500)) {
    const params = [];
    const vals = part.map((n, i) => { params.push(n.domain, n.website); return `($${i * 2 + 1},$${i * 2 + 2},'queued')`; });
    const r = await query(`INSERT INTO companies(domain,website,status) VALUES ${vals.join(',')} ON CONFLICT(domain) DO NOTHING RETURNING id`, params);
    added += r.length;
  }
  if (added) await logActivity('import', `Imported ${added} compan${added === 1 ? 'y' : 'ies'} for research`);
  return { received: rawList.length, added, duplicates: valid.length - added + dupInInput, invalid: invalid.length, invalid_examples: invalid.slice(0, 20) };
}
