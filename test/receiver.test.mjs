import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const SECRET = 'testsecret';
const ROOT = path.resolve(import.meta.dirname, '..');

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function startReceiver() {
  const port = await freePort();
  const queue = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-recv-'));
  const proc = spawn(process.execPath, [path.join(ROOT, 'pipeline/receiver.mjs')], {
    env: { ...process.env, WEBHOOK_SECRET: SECRET, QUEUE_DIR: queue, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`);
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  return { port, queue, proc, stop: () => proc.kill('SIGKILL') };
}

function sign(body) {
  return 'sha256=' + crypto.createHmac('sha256', SECRET).update(body).digest('hex');
}

function payload(extra = {}) {
  return JSON.stringify({
    action: 'labeled',
    issue: { number: 1, title: 't', body: 'b', labels: [{ name: 'auto/agent' }] },
    repository: { full_name: 'o/r', default_branch: 'main' },
    sender: { login: 'human' },
    ...extra,
  });
}

async function post(port, body, sig, p = '/hook', headers = {}) {
  return fetch(`http://127.0.0.1:${port}${p}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'issues',
      'x-hub-signature-256': sig,
      ...headers,
    },
    body,
  });
}

test('receiver: valid signature enqueues, replay dedups', async () => {
  const r = await startReceiver();
  try {
    const body = payload();
    const first = await post(r.port, body, sign(body));
    assert.equal(first.status, 200);
    assert.equal((await first.json()).deduped, undefined);
    const files = fs.readdirSync(path.join(r.queue, 'inbox'));
    assert.equal(files.length, 1);
    const replay = await post(r.port, body, sign(body));
    assert.equal((await replay.json()).deduped, true);
    assert.equal(fs.readdirSync(path.join(r.queue, 'inbox')).length, 1);
  } finally {
    r.stop();
  }
});

test('receiver: bad signature is rejected', async () => {
  const r = await startReceiver();
  try {
    const body = payload();
    const res = await post(r.port, body, 'sha256=' + '0'.repeat(64));
    assert.equal(res.status, 401);
    assert.equal(fs.readdirSync(path.join(r.queue, 'inbox')).length, 0);
  } finally {
    r.stop();
  }
});

test('receiver: POST outside /hook is 404', async () => {
  const r = await startReceiver();
  try {
    const body = payload();
    const res = await post(r.port, body, sign(body), '/elsewhere');
    assert.equal(res.status, 404);
  } finally {
    r.stop();
  }
});

test('receiver: oversized body is rejected', async () => {
  const r = await startReceiver();
  try {
    const body = JSON.stringify({ big: 'x'.repeat(1024 * 1024 + 100) });
    const res = await post(r.port, body, sign(body));
    assert.equal(res.status, 413);
    assert.equal(fs.readdirSync(path.join(r.queue, 'inbox')).length, 0);
  } finally {
    r.stop();
  }
});

test('receiver: health reports queue counts', async () => {
  const r = await startReceiver();
  try {
    const body = payload();
    await post(r.port, body, sign(body));
    const h = await (await fetch(`http://127.0.0.1:${r.port}/health`)).json();
    assert.equal(h.ok, true);
    assert.equal(h.inbox, 1);
  } finally {
    r.stop();
  }
});
