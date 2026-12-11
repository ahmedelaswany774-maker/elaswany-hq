// HQ issue bridge: the HQ page reads and writes tickets.
// Secrets live only in the Render environment: GITHUB_TOKEN (repo access) and HQ_KEY (page key).
// Nothing here is public: every /api route needs the X-HQ-KEY header, and the repo is private.
import http from 'node:http';
import { timingSafeEqual, createHmac, randomBytes } from 'node:crypto';

const PORT = process.env.PORT || 10000;
const TOKEN = process.env.GITHUB_TOKEN || '';
const KEY = process.env.HQ_KEY || '';
const REPO = process.env.GITHUB_REPO || 'ahmedelaswany774-maker/elaswany-hq-data';
const INSTINCT_URL = (process.env.INSTINCT_GATEWAY_URL || '').replace(/\/+$/, '');
const INSTINCT_TOKEN = process.env.INSTINCT_GATEWAY_TOKEN || '';
const INSTINCT_CALLBACK_KEY = process.env.INSTINCT_CALLBACK_KEY || '';
let AGENT_MAP = {};
try {
  const parsed = JSON.parse(process.env.INSTINCT_AGENT_MAP || '{}');
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) AGENT_MAP = parsed;
} catch { console.error('INSTINCT_AGENT_MAP is invalid JSON; no agents will be routed'); }
const EMPLOYEE_IDS = new Set(['exec','hiring','audio','marwan','nour','bishoy','ashraf','decor','animator','gedo','waqeaa','sheikh','taqni','ayman','fbpage','tamer','flow','srt','hq','matrqe','salah','trends','commission','clients','chatgpt','gemini','claude']);
const ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://hq.elaswanystudios.dpdns.org,https://ahmedelaswany774-maker.github.io')
  .split(',').map((s) => s.trim()).filter(Boolean);
const MAX_BODY = Number(process.env.MAX_BODY_CHARS || 4000);
const RATE_MAX = Number(process.env.RATE_LIMIT_MAX || 60);
const RATE_WINDOW = Number(process.env.RATE_LIMIT_WINDOW_MS || 60000);

// Rate limiting is per IP and applies before the key check, so a wrong key cannot be brute-forced cheaply.
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < RATE_WINDOW);
  arr.push(now);
  if (hits.size > 5000) hits.clear();
  hits.set(ip, arr);
  return arr.length > RATE_MAX;
}

function masterOk(given) {
  if (!KEY || !given) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(KEY);
  if (a.length !== b.length) return false;
  try { return timingSafeEqual(a, b); } catch { return false; }
}

// One-tap login: a short-lived, single-use link token is exchanged for a device session.
// Tokens are HMAC-signed with a secret derived from HQ_KEY, so rotating HQ_KEY kills every link and session.
// The key itself never leaves the server. Minting needs the master key; a session cannot mint.
const LINK_TTL_MS = Number(process.env.LINK_TTL_MS || 15 * 60 * 1000);
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_MS || 30 * 24 * 3600 * 1000);
const usedLinks = new Map();
const b64u = (b) => Buffer.from(b).toString('base64url');
function sign(kind, extra, ttl) {
  const payload = b64u(JSON.stringify({ k: kind, exp: Date.now() + ttl, ...extra }));
  const mac = createHmac('sha256', 'hq-link:' + KEY).update(payload).digest('base64url');
  return kind + '1.' + payload + '.' + mac;
}
function verify(token, kind) {
  if (!KEY || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== kind + '1') return null;
  const mac = createHmac('sha256', 'hq-link:' + KEY).update(parts[1]).digest('base64url');
  const x = Buffer.from(mac), y = Buffer.from(parts[2]);
  if (x.length !== y.length || !timingSafeEqual(x, y)) return null;
  let p;
  try { p = JSON.parse(Buffer.from(parts[1], 'base64url').toString()); } catch { return null; }
  if (!p || p.k !== kind || !(p.exp > Date.now())) return null;
  return p;
}
function keyOk(given) {
  if (masterOk(given)) return true;
  return !!verify(String(given || ''), 's');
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
    headers['Access-Control-Allow-Headers'] = 'content-type,x-hq-key';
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

function issueView(i) {
  return {
    number: i.number,
    title: i.title,
    body: i.body || '',
    state: i.state,
    created_at: i.created_at,
    updated_at: i.updated_at,
    comments: i.comments,
    url: i.html_url,
  };
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '';
  const url = new URL(req.url, 'http://localhost');
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';

  if (req.method === 'OPTIONS') return send(res, 204, {}, origin);
  if (url.pathname === '/health' || url.pathname === '/') {
    return send(res, 200, { ok: true, service: 'hq-issue-api' }, origin);
  }

  // Instinct calls back server-to-server; it does not have a browser Origin header.
  if (req.method === 'POST' && url.pathname === '/api/agent/reply') {
    if (!INSTINCT_CALLBACK_KEY || !secretOk(req.headers['x-instinct-callback-key'], INSTINCT_CALLBACK_KEY))
      return send(res, 401, { error: 'callback_unauthorized' }, origin);
    if (rateLimited(ip)) return send(res, 429, { error: 'rate_limited' }, origin);
    if (!TOKEN) return send(res, 500, { error: 'server_misconfigured' }, origin);
    let payload;
    try { payload = JSON.parse((await readBody(req)) || '{}'); }
    catch { return send(res, 400, { error: 'bad_json' }, origin); }
    const number = Number(payload.issue_number);
    const employeeId = clean(payload.employee_id, 64);
    const reply = clean(payload.reply, MAX_BODY);
    if (!Number.isSafeInteger(number) || number < 1 || !EMPLOYEE_IDS.has(employeeId) || !reply)
      return send(res, 400, { error: 'issue_employee_and_reply_required' }, origin);
    if (!agentFor(employeeId)) return send(res, 403, { error: 'employee_not_mapped' }, origin);
    const issue = await gh('/repos/' + REPO + '/issues/' + number);
    if (issue.status !== 200) return send(res, 404, { error: 'issue_not_found' }, origin);
    if (!(issue.data.title || '').startsWith('[HQ-CHAT] ' + employeeId + ' |'))
      return send(res, 403, { error: 'employee_issue_mismatch' }, origin);
    const existingComments = await gh('/repos/' + REPO + '/issues/' + number + '/comments?per_page=100');
    if (existingComments.status === 200 && Array.isArray(existingComments.data) &&
        existingComments.data.some(c => String(c.body || '').trim() === reply))
      return send(res, 200, { ok: true, duplicate: true, issue_number: number }, origin);
    const posted = await addIssueComment(number, reply);
    if (posted.status !== 201) return send(res, 502, { error: 'reply_storage_failed', status: posted.status }, origin);
    return send(res, 201, { ok: true, issue_number: number }, origin);
  }

  // Everything below is for the HQ page only.
  if (!ORIGINS.includes(origin)) return send(res, 403, { error: 'origin_not_allowed' }, origin);
  if (rateLimited(ip)) return send(res, 429, { error: 'rate_limited' }, origin);
  if (!TOKEN || !KEY) return send(res, 500, { error: 'server_misconfigured' }, origin);

  // POST /api/redeem {token}: exchange a one-time link token for a device session (no key header needed).
  if (req.method === 'POST' && url.pathname === '/api/redeem') {
    let payload;
    try { payload = JSON.parse((await readBody(req)) || '{}'); } catch { return send(res, 400, { error: 'bad_json' }, origin); }
    const p = verify(String(payload.token || ''), 'l');
    if (!p) return send(res, 401, { error: 'link_invalid_or_expired' }, origin);
    const now = Date.now();
    for (const [id, exp] of usedLinks) if (exp < now) usedLinks.delete(id);
    if (usedLinks.has(p.id)) return send(res, 401, { error: 'link_already_used' }, origin);
    usedLinks.set(p.id, p.exp);
    return send(res, 200, { session: sign('s', { id: randomBytes(6).toString('hex') }, SESSION_TTL_MS), expires_in: Math.floor(SESSION_TTL_MS / 1000) }, origin);
  }
  // POST /api/link-mint: master key only. Returns a single-use token valid for LINK_TTL_MS.
  if (req.method === 'POST' && url.pathname === '/api/link-mint') {
    if (!masterOk(req.headers['x-hq-key'])) return send(res, 401, { error: 'unauthorized' }, origin);
    return send(res, 200, { token: sign('l', { id: randomBytes(8).toString('hex') }, LINK_TTL_MS), expires_in: Math.floor(LINK_TTL_MS / 1000) }, origin);
  }
  if (!keyOk(req.headers['x-hq-key'])) return send(res, 401, { error: 'unauthorized' }, origin);

  try {
    // GET /api/agents -> only desks explicitly mapped to a real Instinct agent are online.
    if (req.method === 'GET' && url.pathname === '/api/agents') {
      const agents = {};
      for (const id of EMPLOYEE_IDS) agents[id] = gatewayReady(id) ? 'agent' : 'offline';
      return send(res, 200, { agents, gateway_configured: !!(INSTINCT_URL && INSTINCT_TOKEN && INSTINCT_CALLBACK_KEY) }, origin);
    }

    // POST /api/agent/message {employee_id, employee_name, department, message, client_message_id}
    if (req.method === 'POST' && url.pathname === '/api/agent/message') {
      const raw = await readBody(req);
      let payload;
      try { payload = JSON.parse(raw || '{}'); } catch { return send(res, 400, { error: 'bad_json' }, origin); }
      const employeeId = clean(payload.employee_id, 64);
      const employeeName = clean(payload.employee_name, 100);
      const department = clean(payload.department, 100);
      const message = clean(payload.message, MAX_BODY);
      const clientMessageId = clean(payload.client_message_id, 100);
      if (!EMPLOYEE_IDS.has(employeeId) || !employeeName || !department || !message)
        return send(res, 400, { error: 'employee_message_required' }, origin);
      const agentId = agentFor(employeeId);
      if (!gatewayReady(employeeId))
        return send(res, 503, { error: 'agent_not_configured', employee_id: employeeId, message: 'هذا الموظف غير مربوط بوكيله في Instinct بعد.' }, origin);

      const title = '[HQ-CHAT] ' + employeeId + ' | ' + employeeName;
      const issueBody = 'HQ-CHAT\nالموظف: ' + employeeName + '\nالقسم: ' + department +
        '\nمعرّف الوكيل: ' + agentId + '\nمعرّف الرسالة: ' + clientMessageId + '\n---\n' + message;
      // Reuse the same issue on retries. The browser keeps client_message_id stable.
      let created = null;
      if (clientMessageId) {
        const recent = await gh('/repos/' + REPO + '/issues?state=all&per_page=100&sort=created&direction=desc');
        if (recent.status === 200 && Array.isArray(recent.data)) {
          const match = recent.data.find(x => !x.pull_request && x.title === title &&
            String(x.body || '').includes('معرّف الرسالة: ' + clientMessageId));
          if (match) created = { status: 201, data: match };
        }
      }
      if (!created) created = await gh('/repos/' + REPO + '/issues', {
        method: 'POST', body: JSON.stringify({ title, body: issueBody }),
      });
      if (created.status !== 201)
        return send(res, 502, { error: 'github_error', status: created.status, message: created.data.message }, origin);

      const envelope = {
        schema: 'instinct.hq.message.v1',
        event: 'hq.employee.message',
        message_id: clientMessageId || String(created.data.number),
        employee: { id: employeeId, name: employeeName, department, agent_id: agentId },
        conversation: { provider: 'github_issue', issue_number: created.data.number, issue_url: created.data.html_url },
        message: { role: 'user', content: message },
        callback: { method: 'POST', url: (process.env.PUBLIC_SERVICE_URL || 'https://hq-issue-api.onrender.com').replace(/\\/+$/, '') + '/api/agent/reply',
          auth_header: 'X-Instinct-Callback-Key', required_fields: ['issue_number', 'employee_id', 'reply'] }
      };
      let gateway;
      try {
        gateway = await fetch(INSTINCT_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + INSTINCT_TOKEN,
            'Idempotency-Key': clientMessageId || String(created.data.number) },
          body: JSON.stringify(envelope),
          signal: AbortSignal.timeout(20000),
        });
      } catch (err) {
        await addIssueComment(created.data.number, 'status: dispatch_failed\nتعذر الوصول إلى بوابة Instinct: ' + clean(err.message, 160));
        return send(res, 502, { error: 'instinct_gateway_unreachable', issue_number: created.data.number }, origin);
      }
      const gatewayText = await gateway.text();
      let gatewayData = {};
      try { gatewayData = gatewayText ? JSON.parse(gatewayText) : {}; } catch {}
      if (!gateway.ok) {
        await addIssueComment(created.data.number, 'status: dispatch_failed\nبوابة Instinct رفضت الطلب (HTTP ' + gateway.status + ').');
        return send(res, 502, { error: 'instinct_gateway_rejected', status: gateway.status, issue_number: created.data.number }, origin);
      }
      if (typeof gatewayData.reply === 'string' && gatewayData.reply.trim()) {
        const posted = await addIssueComment(created.data.number, clean(gatewayData.reply, MAX_BODY));
        if (posted.status !== 201)
          return send(res, 502, { error: 'reply_storage_failed', issue_number: created.data.number }, origin);
        return send(res, 201, { number: created.data.number, url: created.data.html_url, state: 'answered' }, origin);
      }
      return send(res, 202, { number: created.data.number, url: created.data.html_url, state: 'queued' }, origin);
    }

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

    // GET /api/issue/:number -> issue (with body) + comments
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
        ...issueView(issue.data),
        comments: list,
        staff_replies: list.filter((c) => c.staff).length,
      }, origin);
    }

    // GET /api/issues -> every issue with its body and reply count
    if (req.method === 'GET' && url.pathname === '/api/issues') {
      const q = (extra) => encodeURIComponent('repo:' + REPO + ' type:issue ' + extra);
      const [r, openQ, allQ] = await Promise.all([
        gh('/repos/' + REPO + '/issues?state=all&per_page=100&sort=created&direction=desc'),
        gh('/search/issues?q=' + q('state:open') + '&per_page=1'),
        gh('/search/issues?q=' + q('') + '&per_page=1'),
      ]);
      if (r.status !== 200) return send(res, 502, { error: 'github_error', status: r.status }, origin);
      const items = (Array.isArray(r.data) ? r.data : []).filter((i) => !i.pull_request).map(issueView);
      // Counts come from the search API (type:issue excludes pull requests). Null when the
      // search call is unavailable, so the page shows nothing rather than a wrong number.
      const count = (x) => (x.status === 200 && typeof x.data.total_count === 'number' ? x.data.total_count : null);
      return send(res, 200, { issues: items, returned: items.length, open_count: count(openQ), total: count(allQ) }, origin);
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

server.listen(PORT, () => console.log('hq-issue-api listening on ' + PORT));
