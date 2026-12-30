#!/usr/bin/env node
// pollinator receiver: verify webhook HMAC, enqueue job files.
// Node stdlib only. The queue directory is the only interface to the worker.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SECRET = process.env.WEBHOOK_SECRET || '';
const QUEUE = process.env.QUEUE_DIR || '/queue';
const PORT = Number(process.env.PORT || 8081);
const DIRS = ['inbox', 'done', 'failed', 'work'].map((d) => path.join(QUEUE, d));
for (const d of DIRS) fs.mkdirSync(d, { recursive: true });

if (!SECRET) {
  console.error('pollinator receiver: WEBHOOK_SECRET is required; refusing to start');
  process.exit(1);
}

// GitHub sends X-Hub-Signature-256; Gitea/Forgejo send their own signature
// header. Both are sha256=<hex> HMAC of the raw body. Accept any of them.
const SIG_HEADERS = ['x-hub-signature-256', 'x-gitea-signature', 'x-forgejo-signature'];
const EVENT_HEADERS = ['x-github-event', 'x-gitea-event', 'x-forgejo-event', 'x-event-type'];

function signatureValid(raw, req) {
  for (const h of SIG_HEADERS) {
    const v = req.headers[h];
    if (!v) continue;
    const m = /^sha256=([0-9a-f]+)$/i.exec(String(v).trim());
    if (!m) continue;
    const expected = crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
    const a = Buffer.from(m[1], 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  return false;
}

function eventOf(req) {
  for (const h of EVENT_HEADERS) {
    if (req.headers[h]) return String(req.headers[h]).trim();
  }
  return 'unknown';
}

function count(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length;
  } catch {
    return 0;
  }
}

function send(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer((req, res) => {
  const pathname = (req.url || '/').split('?')[0];
  if (req.method === 'GET' && pathname === '/health') {
    send(res, 200, {
      ok: true,
      inbox: count(path.join(QUEUE, 'inbox')),
      done: count(path.join(QUEUE, 'done')),
      failed: count(path.join(QUEUE, 'failed')),
    });
    return;
  }
  if (pathname !== '/hook') {
    send(res, 404, { ok: false, error: 'not found' });
    return;
  }
  if (req.method !== 'POST') {
    send(res, 405, { ok: false, error: 'method' });
    return;
  }
  const MAX_BODY = 1024 * 1024;
  const chunks = [];
  let size = 0;
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX_BODY) {
      send(res, 413, { ok: false, error: 'payload too large' });
      req.destroy();
      return;
    }
    chunks.push(c);
  });
  req.on('end', () => {
    if (size > MAX_BODY) return;
    const raw = Buffer.concat(chunks);
    if (!signatureValid(raw, req)) {
      console.error(`rejected unsigned/bad delivery from ${req.socket.remoteAddress}`);
      send(res, 401, { ok: false, error: 'signature' });
      return;
    }
    let body;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      send(res, 400, { ok: false, error: 'json' });
      return;
    }
    const event = eventOf(req);
    const action = String(body?.action || '');
    const repo = String(body?.repository?.full_name || body?.repository?.name || '');
    const number = body?.issue?.number ?? body?.pull_request?.number ?? body?.number ?? 0;
    const labels = (body?.issue?.labels || body?.pull_request?.labels || [])
      .map((l) => (typeof l === 'string' ? l : l?.name))
      .filter(Boolean);
    // Content-hash id: forge retries of the same payload dedup; distinct
    // events on the same issue do not.
    const digest = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
    const id = `${event}-${action || 'x'}-${number}-${digest}`.replace(/[^a-zA-Z0-9._-]/g, '_');
    const file = path.join(QUEUE, 'inbox', `${id}.json`);
    if (fs.existsSync(file)) {
      send(res, 200, { ok: true, deduped: true });
      return;
    }
    const job = {
      id,
      received_at: new Date().toISOString(),
      event,
      action,
      repo,
      number,
      labels,
      payload: body,
    };
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(job, null, 2));
    fs.renameSync(tmp, file);
    console.log(`enqueued ${id} repo=${repo || '?'} event=${event} labels=${labels.join(',') || '-'}`);
    send(res, 200, { ok: true });
  });
});

server.on('clientError', (_err, socket) => {
  socket.destroy();
});

server.on('error', (err) => {
  console.error('receiver error:', err.message);
  process.exit(1);
});

server.listen(PORT, () => {
  const addr = server.address();
  const port = addr && typeof addr === 'object' ? addr.port : PORT;
  console.log(`pollinator receiver listening on :${port}, queue at ${QUEUE}`);
});
