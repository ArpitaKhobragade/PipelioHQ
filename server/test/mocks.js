// Local stand-ins for the *external* services so the whole pipeline can be exercised offline.
// They are only used by the automated tests; the product itself never fabricates data.
import http from 'node:http';

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve({ server: s, port: s.address().port }));
  });
}
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)); });
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };

// ---------------- company website ----------------
export async function startSite() {
  const calls = [];
  const { server, port } = await listen((req, res) => {
    calls.push(req.url);
    const host = `127.0.0.1`;
    if (req.url === '/robots.txt') return send(res, 200, 'User-agent: *\nDisallow: /private\n', 'text/plain');
    if (req.url === '/') {
      return send(res, 200, `<!doctype html><html><head><title>Acme Robotics | Home</title>
        <meta name="description" content="Acme builds warehouse robots.">
        <script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Acme Robotics","foundingDate":"2015-03-01",
         "sameAs":["https://www.linkedin.com/company/acme-robotics","https://twitter.com/acme"],
         "address":{"@type":"PostalAddress","addressLocality":"Pune","addressCountry":"India"}}</script></head>
        <body><nav><a href="/about">About us</a><a href="/team">Our Team</a><a href="/contact">Contact</a><a href="/careers">Careers</a><a href="/private/team">Secret team</a></nav>
        <h1>Acme Robotics</h1><p>We are a team of 120 employees. Founded in 2015.</p></body></html>`, 'text/html');
    }
    if (req.url === '/about') return send(res, 200, '<html><head><title>About</title></head><body><p>About Acme Robotics, founded in 2015.</p></body></html>', 'text/html');
    if (req.url === '/team') {
      return send(res, 200, `<html><head><title>Team</title></head><body><h1>Meet the team</h1><div class="grid">
        <div class="member"><h3>Jane Doe</h3><p>Co-Founder &amp; CEO</p><a href="https://www.linkedin.com/in/jane-doe-acme">LinkedIn</a></div>
        <div class="member"><h3>Alex Kim</h3><p>VP Engineering</p><a href="mailto:alex@${host}">Email</a></div>
        <div class="member"><h3>Meera Nair</h3><p>Office Dog Walker</p></div>
        </div></body></html>`, 'text/html');
    }
    if (req.url === '/contact') return send(res, 200, `<html><head><title>Contact</title></head><body><a href="mailto:hello@${host}">hello@${host}</a><a href="tel:+912012345678">call</a></body></html>`, 'text/html');
    if (req.url === '/careers') return send(res, 200, '<html><head><title>Careers</title></head><body><h2>Join us</h2><p>Open roles</p></body></html>', 'text/html');
    if (req.url === '/listing') {
      const card = (n, d, w) => `<div class="card"><h3>${n}</h3><p>${d}</p>${w ? `<a href="${w}">Visit website</a>` : ''}</div>`;
      return send(res, 200, `<html><head><title>Our Portfolio</title></head><body><nav><a href="/">Home</a><a href="/about">About</a><a href="/contact">Contact</a><a href="/blog">Blog</a><a href="/team">Team</a><a href="/jobs">Careers</a></nav>
        <h1>Portfolio companies</h1><div class="grid">${card('Acme Robotics', 'Warehouse robots', 'https://acme-robotics.example.org/')}${card('Northwind Foundry', 'Metal casting software', 'https://northwind-foundry.example.org')}
        ${card('Globex Labs', 'Climate analytics', 'https://www.globex-labs.example.org/about')}${card('Initech', 'Enterprise tooling', '')}${card('Umbrella Health', 'Clinical data', 'https://umbrella-health.example.org')}
        ${card('Hooli', 'Search', 'https://twitter.com/hooli')}</div><footer><a href="/privacy">Privacy Policy</a><a href="/terms">Terms</a><a href="/sitemap">Sitemap</a><a href="/cookies">Cookies</a><a href="/x">Press</a><a href="/y">Events</a></footer></body></html>`, 'text/html');
    }
    if (req.url === '/listing-table') {
      return send(res, 200, '<html><head><title>Directory</title></head><body><table><tr><th>Rank</th><th>Company</th><th>Website</th></tr>' +
        ['Alpha Dynamics|https://alpha-dynamics.example.org', 'Beta Works|https://beta-works.example.org', 'Gamma Grid|', 'Delta Forge|https://delta-forge.example.org'].map((r, i) => { const [n, w] = r.split('|'); return `<tr><td>${i + 1}</td><td>${n}</td><td>${w ? `<a href="${w}">${w}</a>` : ''}</td></tr>`; }).join('') + '</table></body></html>', 'text/html');
    }
    if (req.url === '/listing-many') {
      const names = ['Orbit Pay', 'Quill Health', 'Rivet Cloud', 'Sable Grid', 'Tern Labs', 'Umber AI', 'Vela Bio', 'Wren Data', 'Xeno Works'];
      return send(res, 200, `<html><head><title>Investments</title></head><body><nav><a href="/">Home</a></nav><div class="rows">${names.map((n, i) => `<div class="row-item"><span class="co">${n}</span><span>202${i % 6}</span><a href="https://${n.toLowerCase().replace(/ /g, '-')}.example.org">↗</a></div>`).join('')}</div></body></html>`, 'text/html');
    }
    if (req.url.startsWith('/listing-paged')) {
      const pg = Number((req.url.match(/page=(\d+)/) || [, 1])[1]);
      const cards = Array.from({ length: 5 }, (_, i) => `Paged Co ${String.fromCharCode(65 + (pg - 1) * 5 + i)}`);
      return send(res, 200, `<html><head><title>Paged list</title></head><body><div class="grid">${cards.map((n) => `<div class="card"><h3>${n}</h3><a href="https://${n.toLowerCase().replace(/ /g, '-')}.example.org">Visit</a></div>`).join('')}</div>
        <div class="pager">${[1, 2, 3].map((n) => `<a href="/listing-paged?page=${n}">${n}</a>`).join('')}</div></body></html>`, 'text/html');
    }
    if (req.url === '/listing-empty') return send(res, 200, '<html><head><title>Hi</title></head><body><h1>Welcome</h1><p>Nothing to list here.</p><a href="/about">About</a></body></html>', 'text/html');
    if (req.url.startsWith('/private')) return send(res, 200, '<html><body><h3>Hidden Person</h3><p>CEO</p></body></html>', 'text/html');
    send(res, 404, 'nope', 'text/plain');
  });
  return { server, port, calls, url: `http://127.0.0.1:${port}` };
}

// ---------------- Serper (Google results) ----------------
// One response containing everything a single comprehensive query could surface (simulated data for tests only).
export async function startSerper() {
  const queries = [];
  const li = (name, headline, slug, snippet) => ({ title: `${name} - ${headline} | LinkedIn`, link: `https://www.linkedin.com/in/${slug}`, snippet });
  const { server, port } = await listen(async (req, res) => {
    if (req.headers['x-api-key'] === 'quota-key') return send(res, 429, { message: 'Not enough credits' });
    if (req.headers['x-api-key'] !== 'test-serper-key') return send(res, 403, { message: 'bad key' });
    const { q } = JSON.parse(await readBody(req));
    queries.push(q);
    if (q.includes('Northwind Foundry')) return send(res, 200, { organic: [
      { title: 'Northwind Foundry | LinkedIn', link: 'https://www.linkedin.com/company/northwind-foundry', snippet: 'Northwind Foundry | 3,210 followers on LinkedIn. Metal casting software.' },
      li('Nora Wells', 'Founder - Northwind Foundry', 'nora-wells-nf', 'Location: Austin · Experience: Northwind Foundry'),
      li('Omar Reyes', 'Co-Founder & CTO - Northwind Foundry', 'omar-reyes-nf', 'Location: Austin · Experience: Northwind Foundry'),
      li('Lena Park', 'Recruiter - Northwind Foundry', 'lena-park-nf', 'Location: Dallas · Experience: Northwind Foundry'),
    ] });
    if (!q.includes('Acme Robotics')) return send(res, 200, { organic: [] });
    send(res, 200, { organic: [
      { title: 'Acme Robotics | LinkedIn', link: 'https://www.linkedin.com/company/acme-robotics', snippet: 'Acme Robotics | 12,345 followers on LinkedIn. We build robots for every warehouse. | Acme Robotics is a robotics company.' },
      li('Jane Doe', 'Co-Founder & CEO - Acme Robotics', 'jane-doe-acme', 'Pune, Maharashtra, India · Co-Founder & CEO · Acme Robotics · Experience: Acme Robotics · Google · Education: MIT'),
      li('Rahul Mehta', 'Co-Founder - Acme Robotics', 'rahul-mehta-7', 'Location: Delhi · Experience: Acme Robotics · Education: IIT'),
      li('Sana Iyer', 'Founder - Acme Robotics', 'sana-iyer-1', 'Location: Pune · Experience: Acme Robotics'),
      li('Alex Kim', 'VP Engineering - Acme Robotics', 'alex-kim-42', 'Location: Pune, India · 500+ connections · Experience: Acme Robotics · Previously: Bosch · Education: IIT'),
      li('Priya Rao', 'HR Manager - Acme Robotics', 'priya-rao', 'Location: Pune · Experience: Acme Robotics · TCS'),
      li('Tom Hire', 'Technical Recruiter at Acme Robotics', 'tom-hire', 'Location: Mumbai · Experience: Acme Robotics'),
      li('Dev Singh', 'Software Engineer at Acme Robotics', 'dev-singh', 'Location: Pune · Experience: Acme Robotics'),
      li('Old Guy', 'Former CTO at Acme Robotics', 'old-guy', 'Experience: Acme Robotics · Education: X'),
      li('Wrong Co', 'CEO at Other Corp', 'wrong-co', 'Experience: Other Corp · Education: X'),
      li('Weak Match', 'Director - Other Corp', 'weak-match', 'Experience: Other Corp · previously collaborated with Acme Robotics on pilots'),
      li('Mystery Person', 'Engineer', 'mystery', 'Experience: Somewhere'),
      { title: 'Acme Robotics hires', link: 'https://press.example.com/acme-hr', snippet: 'Acme Robotics appoints Maria Garcia as Head of HR.' },
      { title: 'About Acme Robotics', link: 'https://press.example.com/acme-story', snippet: 'Acme Robotics was founded by Jane Doe and Rahul Mehta in 2019 in Pune.' },
    ] });
  });
  return { server, port, queries, url: `http://127.0.0.1:${port}` };
}

// ---------------- Google OAuth + Sheets (in-memory spreadsheet) ----------------
export async function startGoogle() {
  const state = { tabs: { Sheet1: [] }, failNext: 0, calls: [], tokenRequests: 0 };
  const colIdx = (c) => c.split('').reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const parseRange = (r) => {
    const m = decodeURIComponent(r).match(/^'?(.+?)'?!([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?$/);
    if (!m) return null;
    return { tab: m[1].replace(/''/g, "'"), c1: colIdx(m[2]), r1: m[3] ? +m[3] : 1, c2: m[4] ? colIdx(m[4]) : null, r2: m[5] ? +m[5] : null };
  };
  const { server, port } = await listen(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const body = await readBody(req);
    const p = u.pathname;
    state.calls.push(`${req.method} ${p}`);
    if (p === '/token') { state.tokenRequests++; return send(res, 200, { access_token: 'at-' + state.tokenRequests, refresh_token: 'rt-1', expires_in: 3600 }); }
    if (p === '/userinfo') return send(res, 200, { email: 'tester@example.com' });
    if (!p.startsWith('/v4/spreadsheets')) return send(res, 404, {});
    if (!req.headers.authorization?.startsWith('Bearer at-')) return send(res, 401, { error: { message: 'unauthenticated' } });
    if (state.failNext > 0) { state.failNext--; return send(res, 403, { error: { message: 'The caller does not have permission' } }); }
    const rest = p.slice('/v4/spreadsheets'.length);
    if (rest === '' && req.method === 'POST') return send(res, 200, { spreadsheetId: 'sheet1', spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet1' });
    if (rest === '/sheet1' && req.method === 'GET') return send(res, 200, { properties: { title: 'Test Leads' }, sheets: Object.keys(state.tabs).map((title) => ({ properties: { title, sheetId: 7 } })) });
    if (rest === '/sheet1:batchUpdate') {
      for (const r of JSON.parse(body).requests) {
        if (r.addSheet) state.tabs[r.addSheet.properties.title] = [];
        if (r.updateSheetProperties) { const nt = r.updateSheetProperties.properties.title; state.tabs[nt] = state.tabs.Leads; delete state.tabs.Leads; state.renamed = nt; }
      }
      return send(res, 200, {});
    }
    if (rest === '/sheet1/values:batchUpdate') {
      for (const d of JSON.parse(body).data) {
        const r = parseRange(d.range);
        const rows = (state.tabs[r.tab] ||= []);
        rows[r.r1 - 1] = d.values[0];
      }
      return send(res, 200, {});
    }
    const vm = rest.match(/^\/sheet1\/values\/(.+?)(:append)?$/);
    if (vm) {
      const r = parseRange(vm[1]);
      const rows = (state.tabs[r.tab] ||= []);
      if (vm[2]) {
        const vals = JSON.parse(body).values;
        const start = rows.length + 1;
        rows.push(...vals);
        return send(res, 200, { updates: { updatedRange: `'${r.tab}'!A${start}:R${start + vals.length - 1}`, updatedRows: vals.length } });
      }
      if (req.method === 'PUT') { rows[r.r1 - 1] = JSON.parse(body).values[0]; return send(res, 200, {}); }
      const out = [];
      const last = r.r2 || rows.length;
      for (let i = r.r1 - 1; i < last && i < rows.length; i++) {
        const row = rows[i] || [];
        out.push(r.c2 === null || r.c1 === r.c2 ? (row[r.c1] !== undefined && row[r.c1] !== '' ? [row[r.c1]] : []) : row.slice(r.c1, r.c2 + 1));
      }
      return send(res, 200, { values: out });
    }
    send(res, 404, {});
  });
  return { server, port, state, url: `http://127.0.0.1:${port}` };
}
