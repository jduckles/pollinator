import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { route, buildPrompt, apiBase, shellQuote, senderAllowed, senderOf, modelFlag } from '../pipeline/lib.mjs';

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

test('buildPrompt rejects path traversal in lens labels', () => {
  const lensDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-lens-'));
  fs.writeFileSync(path.join(lensDir, 'kiss.md'), 'legit');
  const secret = path.join(os.tmpdir(), 'secret.md');
  fs.writeFileSync(secret, 'LEAKED');
  const relative = path.relative(lensDir, secret).replace(/\.md$/, '');
  const prompt = buildPrompt(
    {
      id: 'j2',
      event: 'pull_request',
      number: 1,
      repo: 'o/r',
      labels: [`lens/${relative}`],
      payload: { pull_request: { title: 'T', body: 'B' } },
    },
    'reviewer',
    { forgeUrl: 'http://forgejo:3000', lensDir }
  );
  assert.ok(!prompt.includes('LEAKED'), 'path traversal must not leak file contents');
  fs.rmSync(secret);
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

test('run: demo mode posts formatted comment', async () => {
  const http = await import('node:http');
  const posted = [];
  const api = http.createServer((req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('[]');
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      posted.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end('{"id":1}');
    });
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const port = api.address().port;

  const eventDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-event-'));
  const eventFile = path.join(eventDir, 'event.json');
  fs.writeFileSync(eventFile, JSON.stringify({
    action: 'labeled',
    label: { name: 'auto/agent' },
    issue: { number: 42, title: 'test', body: 'do the thing', labels: [{ name: 'auto/agent' }] },
    repository: { full_name: 'owner/repo', default_branch: 'main' },
    sender: { login: 'human' },
  }));

  const saved = { ...process.env };
  process.env.GITHUB_EVENT_PATH = eventFile;
  process.env.GITHUB_EVENT_NAME = 'issues';
  process.env.GITHUB_SERVER_URL = `http://127.0.0.1:${port}`;
  process.env.FORGE_TOKEN = 'tok';
  process.env.OPENCODE_MODEL = '';
  process.env.ALLOWED_USERS = '';
  process.env.DRY_RUN = '0';
  process.env.LENS_DIR = '/nonexistent';

  try {
    const { run } = await import('../pipeline/run.mjs');
    const result = await run(eventFile, 'issues');
    assert.equal(result.role, 'coder');
    assert.equal(result.comment, 'posted');
    assert.ok(posted.length >= 1);
    assert.ok(posted[0].body.includes('Coder'));
    assert.ok(posted[0].body.includes('pollinator demo'));
  } finally {
    Object.assign(process.env, saved);
    api.close();
  }
});
