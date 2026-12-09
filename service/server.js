// HQ issue bridge: the HQ page creates issues and reads staff replies.
// Token lives only in the Render environment (GITHUB_TOKEN).
import http from 'node:http';

const PORT = process.env.PORT || 10000;
const TOKEN = process.env.GITHUB_TOKEN || '';
const REPO = process.env.GITHUB_REPO || 'ahmedelaswany774-maker/elaswany-hq';
const ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://hq.elaswanystudios.dpdns.org,https://ahmedelaswany774-maker.github.io')
  .split(',').map((s) => s.trim()).filter(Boolean);
const MAX_BODY = Number(process.env.MAX_BODY_CHARS || 4000);
const RATE_MAX = Number(process.env.RATE_LIMIT_MAX || 12);
const RATE_WINDOW = Number(process.env.RATE_LIMIT_WINDOW_MS || 60000);

const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < RATE_WINDOW);
  arr.push(now);
  if (hits.size > 5000) hits.clear();
  hits.set(ip, arr);
  return arr.length > RATE_MAX;
}

async function gh(path, opts = {}) {
  const r = await fetch('https://api.github.com' + path, {
    ...opts,
    headers: {
      Authorization: 'Bearer ' + TOKEN,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'hq-issue-api',
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { message: text.slice(0, 300) }; }
  return { status: r.status, data };
}

function send(res, status, body, origin) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (origin && ORIGINS.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET,POST,OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'content-type';
    headers['Access-Control-Max-Age'] = '86400';
    headers.Vary = 'Origin';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY + 1024) { reject(new Error('too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const clean = (s, max) => String(s == null ? '' : s).replace(/\u0000/g, '').trim().slice(0, max);

function commentView(c) {
  const assoc = c.author_association || '';
  return {
    id: c.id,
    author: (c.user && c.user.login) || 'unknown',
    body: c.body || '',
    created_at: c.created_at,
    staff: ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(assoc),
  };
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '';
  const url = new URL(req.url, 'http://localhost');
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';

  if (req.method === 'OPTIONS') return send(res, 204, {}, origin);
  if (url.pathname === '/health' || url.pathname === '/') {
    return send(res, 200, { ok: true, service: 'hq-issue-api', repo: REPO }, origin);
  }

  // Everything below is for the HQ page only.
  if (!ORIGINS.includes(origin)) return send(res, 403, { error: 'origin_not_allowed' }, origin);
  if (rateLimited(ip)) return send(res, 429, { error: 'rate_limited' }, origin);
  if (!TOKEN) return send(res, 500, { error: 'server_misconfigured' }, origin);

  try {
    // POST /api/issue  {title, body}
    if (req.method === 'POST' && url.pathname === '/api/issue') {
      const raw = await readBody(req);
      let payload;
      try { payload = JSON.parse(raw || '{}'); } catch { return send(res, 400, { error: 'bad_json' }, origin); }
      const rawBody = String(payload.body == null ? '' : payload.body);
      if (rawBody.length > MAX_BODY) return send(res, 413, { error: 'body_too_long', max: MAX_BODY }, origin);
      const title = clean(payload.title, 140);
      const body = clean(payload.body, MAX_BODY);
      if (!title || !body) return send(res, 400, { error: 'title_and_body_required' }, origin);
      const r = await gh('/repos/' + REPO + '/issues', {
        method: 'POST',
        body: JSON.stringify({ title, body }),
      });
      if (r.status !== 201) return send(res, 502, { error: 'github_error', status: r.status, message: r.data.message }, origin);
      return send(res, 201, { number: r.data.number, url: r.data.html_url, state: r.data.state }, origin);
    }

    // GET /api/issue/:number  -> issue + comments (staff replies included)
    const m = url.pathname.match(/^\/api\/issue\/(\d+)$/);
    if (req.method === 'GET' && m) {
      const n = m[1];
      const [issue, comments] = await Promise.all([
        gh('/repos/' + REPO + '/issues/' + n),
        gh('/repos/' + REPO + '/issues/' + n + '/comments?per_page=100'),
      ]);
      if (issue.status !== 200) return send(res, issue.status === 404 ? 404 : 502, { error: 'issue_not_found' }, origin);
      const list = Array.isArray(comments.data) ? comments.data.map(commentView) : [];
      return send(res, 200, {
        number: issue.data.number,
        title: issue.data.title,
        state: issue.data.state,
        created_at: issue.data.created_at,
        url: issue.data.html_url,
        comments: list,
        staff_replies: list.filter((c) => c.staff).length,
      }, origin);
    }

    // GET /api/issues -> recent issues with staff reply counts
    if (req.method === 'GET' && url.pathname === '/api/issues') {
      const r = await gh('/repos/' + REPO + '/issues?state=all&per_page=30&sort=created&direction=desc');
      if (r.status !== 200) return send(res, 502, { error: 'github_error', status: r.status }, origin);
      const items = (Array.isArray(r.data) ? r.data : [])
        .filter((i) => !i.pull_request)
        .map((i) => ({
          number: i.number,
          title: i.title,
          state: i.state,
          created_at: i.created_at,
          updated_at: i.updated_at,
          comments: i.comments,
          url: i.html_url,
        }));
      return send(res, 200, { issues: items }, origin);
    }

    // POST /api/issue/:number/comment  {body}
    const mc = url.pathname.match(/^\/api\/issue\/(\d+)\/comment$/);
    if (req.method === 'POST' && mc) {
      const raw = await readBody(req);
      let payload;
      try { payload = JSON.parse(raw || '{}'); } catch { return send(res, 400, { error: 'bad_json' }, origin); }
      const rawBody = String(payload.body == null ? '' : payload.body);
      if (rawBody.length > MAX_BODY) return send(res, 413, { error: 'body_too_long', max: MAX_BODY }, origin);
      const body = clean(payload.body, MAX_BODY);
      if (!body) return send(res, 400, { error: 'body_required' }, origin);
      const r = await gh('/repos/' + REPO + '/issues/' + mc[1] + '/comments', {
        method: 'POST',
        body: JSON.stringify({ body }),
      });
      if (r.status !== 201) return send(res, 502, { error: 'github_error', status: r.status }, origin);
      return send(res, 201, { id: r.data.id, url: r.data.html_url }, origin);
    }

    return send(res, 404, { error: 'not_found' }, origin);
  } catch (err) {
    const msg = err && err.message === 'too_large' ? 'body_too_large' : 'server_error';
    return send(res, msg === 'body_too_large' ? 413 : 500, { error: msg }, origin);
  }
});

server.listen(PORT, () => console.log('hq-issue-api listening on ' + PORT + ' repo=' + REPO));
