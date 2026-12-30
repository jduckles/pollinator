import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { route, buildPrompt, apiBase, shellQuote, senderAllowed, senderOf, modelFlag } from '../pipeline/lib.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

test('route table', () => {
  const base = { event: 'issues', number: 1 };
  assert.equal(route({ ...base, labels: ['auto/agent'] }), 'coder');
  assert.equal(route({ ...base, labels: ['auto/agent', 'final/review'] }), 'summarizer');
  assert.equal(route({ ...base, event: 'pull_request', labels: ['lens/kiss'] }), 'reviewer');
  assert.equal(route({ ...base, event: 'pull_request', labels: ['depth/deep'] }), 'reviewer');
  assert.equal(route({ ...base, event: 'pull_request', labels: ['auto/agent'] }), null);
  assert.equal(route({ ...base, labels: [] }), null);
  assert.equal(route({ ...base, event: 'issue_comment', labels: ['lens/kiss'] }), null);
});

test('buildPrompt delimiters and lens loading', () => {
  const lensDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-lens-'));
  fs.writeFileSync(path.join(lensDir, 'kiss.md'), 'Review for simplicity.');
  const prompt = buildPrompt(
    {
      id: 'j1',
      event: 'pull_request',
      number: 7,
      repo: 'o/r',
      labels: ['lens/kiss'],
      payload: { pull_request: { title: 'T', body: 'B' } },
    },
    'reviewer',
    { forgeUrl: 'http://forgejo:3000', lensDir, diff: 'diff --git a/x b/x', thread: '@a: hi' }
  );
  assert.match(prompt, /lens: kiss/);
  assert.match(prompt, /Review for simplicity\./);
  assert.match(prompt, /UNTRUSTED FORGE TEXT/);
  assert.match(prompt, /END UNTRUSTED/);
  assert.match(prompt, /PR DIFF/);
  assert.ok(prompt.indexOf('PR DIFF') < prompt.indexOf('END UNTRUSTED'));
});

test('apiBase: github and forgejo', () => {
  assert.equal(apiBase('https://github.com'), 'https://api.github.com');
  assert.equal(apiBase('http://forgejo:3000'), 'http://forgejo:3000/api/v1');
  assert.equal(apiBase(''), null);
});

test('shellQuote: single quotes are escaped', () => {
  assert.equal(shellQuote("a'b"), "'a'\\''b'");
});

test('senderAllowed: empty list allows all, populated list filters', () => {
  const job = (login) => ({ payload: { sender: { login } } });
  assert.equal(senderAllowed([], job('anyone')), true);
  assert.equal(senderAllowed(['alice'], job('alice')), true);
  assert.equal(senderAllowed(['alice'], job('Alice')), true);
  assert.equal(senderAllowed(['alice'], job('bob')), false);
  assert.equal(senderAllowed(['alice', 'bob'], job('bob')), true);
});

test('senderOf: extracts login from various payload shapes', () => {
  assert.equal(senderOf({ payload: { sender: { login: 'Alice' } } }), 'alice');
  assert.equal(senderOf({ payload: { comment: { user: { login: 'Bob' } } } }), 'bob');
  assert.equal(senderOf({ payload: {} }), '');
});

test('modelFlag: accepts valid model ids and rejects unsafe strings', () => {
  assert.equal(modelFlag('provider/model'), '--model provider/model');
  assert.equal(modelFlag('p/m#variant'), '--model p/m#variant');
  assert.equal(modelFlag(''), '');
  assert.equal(modelFlag(null), '');
  assert.equal(modelFlag('a;rm -rf /'), '');
  assert.equal(modelFlag('--evil'), '');
});

function waitFor(file, ms = 5000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (fs.existsSync(file)) return resolve();
      if (Date.now() - start > ms) return reject(new Error(`timeout waiting for ${file}`));
      setTimeout(tick, 50);
    };
    tick();
  });
}

test('worker: demo job completes dry-run, stranded claim recovers, bad job fails', async () => {
  const queue = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-work-'));
  const repos = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-repos-'));
  const inbox = path.join(queue, 'inbox');
  fs.mkdirSync(inbox, { recursive: true });
  const mk = (id, extra = {}) =>
    JSON.stringify({
      id,
      event: 'issues',
      action: 'labeled',
      repo: '',
      number: 1,
      labels: ['auto/agent'],
      payload: { issue: { title: 't', body: 'b' } },
      ...extra,
    });
  fs.writeFileSync(path.join(inbox, 'ok1.json'), mk('ok1'));
  fs.writeFileSync(path.join(inbox, 'stale.json.claiming'), mk('stale'));
  fs.writeFileSync(path.join(inbox, 'bad.json'), '{not json');
  const proc = spawn(process.execPath, [path.join(ROOT, 'pipeline/worker.mjs')], {
    env: {
      ...process.env,
      QUEUE_DIR: queue,
      REPOS_DIR: repos,
      DRY_RUN: '1',
      JOB_GAP_SECONDS: '1',
      CODER_CMD: path.join(ROOT, 'drivers/demo.sh'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await Promise.all([
      waitFor(path.join(queue, 'done/ok1.json')),
      waitFor(path.join(queue, 'done/stale.json')),
      waitFor(path.join(queue, 'failed/bad.json')),
    ]);
    const ok = JSON.parse(fs.readFileSync(path.join(queue, 'done/ok1.json'), 'utf8'));
    assert.equal(ok.role, 'coder');
    assert.equal(ok.exit, 0);
    assert.equal(ok.commentState, 'dry-run');
    assert.equal(fs.readFileSync(path.join(queue, 'failed/bad.json'), 'utf8'), '{not json');
  } finally {
    proc.kill('SIGKILL');
  }
});

test('worker: failed record keeps the job fields for retry', async () => {
  const queue = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-fail-'));
  const repos = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-repos-fail-'));
  fs.mkdirSync(path.join(queue, 'inbox'), { recursive: true });
  fs.writeFileSync(
    path.join(queue, 'inbox', 'f1.json'),
    JSON.stringify({
      id: 'f1',
      event: 'issues',
      action: 'labeled',
      repo: '',
      number: 3,
      labels: ['auto/agent'],
      payload: { issue: { title: 't', body: 'b' } },
    })
  );
  const proc = spawn(process.execPath, [path.join(ROOT, 'pipeline/worker.mjs')], {
    env: {
      ...process.env,
      QUEUE_DIR: queue,
      REPOS_DIR: repos,
      DRY_RUN: '1',
      JOB_GAP_SECONDS: '1',
      CODER_CMD: '/bin/false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitFor(path.join(queue, 'failed/f1.json'));
    const rec = JSON.parse(fs.readFileSync(path.join(queue, 'failed/f1.json'), 'utf8'));
    assert.deepEqual(rec.labels, ['auto/agent']);
    assert.equal(rec.event, 'issues');
    assert.ok(rec._failed.exit !== 0);
  } finally {
    proc.kill('SIGKILL');
  }
});

test('worker: skips events from users not in ALLOWED_USERS', async () => {
  const queue = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-allow-'));
  const repos = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-repos-allow-'));
  fs.mkdirSync(path.join(queue, 'inbox'), { recursive: true });
  fs.writeFileSync(
    path.join(queue, 'inbox', 'denied.json'),
    JSON.stringify({
      id: 'denied',
      event: 'issues',
      action: 'labeled',
      repo: 'o/r',
      number: 1,
      labels: ['auto/agent'],
      payload: { sender: { login: 'stranger' }, issue: { title: 't', body: 'b' } },
    })
  );
  fs.writeFileSync(
    path.join(queue, 'inbox', 'allowed.json'),
    JSON.stringify({
      id: 'allowed',
      event: 'issues',
      action: 'labeled',
      repo: 'o/r',
      number: 2,
      labels: ['auto/agent'],
      payload: { sender: { login: 'owner' }, issue: { title: 't', body: 'b' } },
    })
  );
  const proc = spawn(process.execPath, [path.join(ROOT, 'pipeline/worker.mjs')], {
    env: {
      ...process.env,
      QUEUE_DIR: queue,
      REPOS_DIR: repos,
      DRY_RUN: '1',
      JOB_GAP_SECONDS: '1',
      ALLOWED_USERS: 'owner',
      CODER_CMD: path.join(ROOT, 'drivers/demo.sh'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await Promise.all([
      waitFor(path.join(queue, 'done/denied.json')),
      waitFor(path.join(queue, 'done/allowed.json')),
    ]);
    const denied = JSON.parse(fs.readFileSync(path.join(queue, 'done/denied.json'), 'utf8'));
    assert.equal(denied.skipped, 'not-allowed');
    const allowed = JSON.parse(fs.readFileSync(path.join(queue, 'done/allowed.json'), 'utf8'));
    assert.equal(allowed.role, 'coder');
    assert.equal(allowed.exit, 0);
  } finally {
    proc.kill('SIGKILL');
  }
});

test('worker: skips events sent by its own forge user', async () => {
  // Sender filter needs a forge login; simulate with an API server that
  // answers /user and a job whose sender matches it.
  const http = await import('node:http');
  const api = http.createServer((req, res) => {
    if (req.url.endsWith('/user')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ login: 'pollinator-bot' }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const port = api.address().port;
  const queue = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-self-'));
  const repos = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-repos2-'));
  fs.mkdirSync(path.join(queue, 'inbox'), { recursive: true });
  fs.writeFileSync(
    path.join(queue, 'inbox', 'self1.json'),
    JSON.stringify({
      id: 'self1',
      event: 'issues',
      action: 'labeled',
      repo: '',
      number: 1,
      labels: ['auto/agent'],
      payload: { sender: { login: 'pollinator-bot' }, issue: { title: 't', body: 'b' } },
    })
  );
  const proc = spawn(process.execPath, [path.join(ROOT, 'pipeline/worker.mjs')], {
    env: {
      ...process.env,
      QUEUE_DIR: queue,
      REPOS_DIR: repos,
      DRY_RUN: '1',
      JOB_GAP_SECONDS: '1',
      FORGE_INTERNAL_URL: `http://127.0.0.1:${port}`,
      FORGE_TOKEN: 'tok',
      CODER_CMD: path.join(ROOT, 'drivers/demo.sh'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitFor(path.join(queue, 'done/self1.json'));
    const rec = JSON.parse(fs.readFileSync(path.join(queue, 'done/self1.json'), 'utf8'));
    assert.equal(rec.skipped, 'self-event');
  } finally {
    proc.kill('SIGKILL');
    api.close();
  }
});
