#!/usr/bin/env node
// pollinator run: Forgejo Actions entry point.
// Reads the event from GITHUB_EVENT_PATH, routes to a role, runs OpenCode
// (or echoes the prompt in demo mode), formats the transcript, and posts
// the result as a comment on the forge.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { route, buildPrompt, apiBase, senderOf, senderAllowed, modelFlag } from './lib.mjs';
import { formatComment } from './format.mjs';

const log = (...a) => console.log(new Date().toISOString(), ...a);

const EVENT_PATH = process.env.GITHUB_EVENT_PATH || '';
const EVENT_NAME = process.env.GITHUB_EVENT_NAME || '';
const SERVER_URL = (process.env.FORGE_URL || process.env.GITHUB_SERVER_URL || '').replace(/\/+$/, '');
const TOKEN = process.env.FORGE_TOKEN || process.env.GITHUB_TOKEN || '';
const WORKSPACE = process.env.GITHUB_WORKSPACE || process.cwd();
const MODEL = process.env.OPENCODE_MODEL || '';
const ALLOWED = (process.env.ALLOWED_USERS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const DRY_RUN = process.env.DRY_RUN === '1';
const LENS_DIR = process.env.LENS_DIR || '/app/lenses';
const TIMEOUT_MS = Number(process.env.AGENT_TIMEOUT_SECONDS || 900) * 1000;

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  } catch {
    return '';
  }
}

async function fetchThread(job) {
  const base = apiBase(SERVER_URL);
  if (!base || !TOKEN || !job.repo || !job.number) return '';
  try {
    const res = await fetch(`${base}/repos/${job.repo}/issues/${job.number}/comments?per_page=100&limit=100`, {
      headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/json' },
    });
    if (!res.ok) return '';
    const arr = await res.json();
    if (!Array.isArray(arr)) return '';
    return arr
      .map((c) => `@${c.user?.login || '?'}: ${String(c.body || '').slice(0, 4000)}`)
      .join('\n\n')
      .slice(0, 30000);
  } catch {
    return '';
  }
}

async function postComment(job, body) {
  const base = apiBase(SERVER_URL);
  if (!base || !TOKEN || !job.repo || !job.number) return 'skipped';
  const marker = `<!-- pollinator:run=${job.id} -->`;
  const auth = { authorization: `Bearer ${TOKEN}`, accept: 'application/json' };
  try {
    const existing = await fetch(
      `${base}/repos/${job.repo}/issues/${job.number}/comments?per_page=100&limit=100`,
      { headers: auth }
    );
    if (existing.ok) {
      const arr = await existing.json();
      if (Array.isArray(arr) && arr.some((c) => String(c.body || '').includes(marker))) {
        return 'already posted';
      }
    }
  } catch {}
  try {
    const res = await fetch(`${base}/repos/${job.repo}/issues/${job.number}/comments`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ body: `${body}\n\n${marker}` }),
    });
    return res.ok ? 'posted' : `http ${res.status}`;
  } catch (err) {
    return `error: ${err.message}`;
  }
}

function runAgent(role, promptFile, cwd, job) {
  const args = ['run', '--agent', role, '--auto'];
  if (MODEL) args.push('--model', MODEL);
  const prompt = fs.readFileSync(promptFile, 'utf8');
  args.push(prompt);
  return new Promise((resolve) => {
    const p = spawn('opencode', args, {
      cwd,
      env: {
        ...process.env,
        REPO: job.repo,
        JOB_NUMBER: String(job.number),
        FORGE_API: apiBase(SERVER_URL) || '',
        FORGE_TOKEN: TOKEN,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const chunks = [];
    p.stdout.on('data', (c) => chunks.push(c));
    p.stderr.on('data', (c) => chunks.push(c));
    let killed = false;
    const timer = TIMEOUT_MS > 0 ? setTimeout(() => {
      killed = true;
      try { process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch {} }
    }, TIMEOUT_MS) : null;
    p.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: killed ? 124 : (code ?? -1), transcript: Buffer.concat(chunks).toString('utf8') });
    });
    p.on('error', (err) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, transcript: String(err) });
    });
  });
}

export async function run(eventPath, eventName) {
  if (!eventPath || !fs.existsSync(eventPath)) {
    console.error('event file not found:', eventPath || '(not set)');
    process.exit(1);
  }
  const event = JSON.parse(fs.readFileSync(eventPath, 'utf8'));
  const labels = (event.issue?.labels || event.pull_request?.labels || [])
    .map((l) => (typeof l === 'string' ? l : l?.name))
    .filter(Boolean);
  const job = {
    id: `${eventName}-${event.action || 'x'}-${event.issue?.number || event.pull_request?.number || 0}-${Date.now()}`,
    event: eventName,
    action: event.action || '',
    repo: event.repository?.full_name || '',
    number: event.issue?.number || event.pull_request?.number || 0,
    labels,
    payload: event,
  };

  if (!senderAllowed(ALLOWED, job)) {
    log('skip: sender not in ALLOWED_USERS');
    return { skipped: 'not-allowed' };
  }
  const role = route(job);
  if (!role) {
    log('skip: no route for labels', labels);
    return { skipped: 'no-route' };
  }
  log('role:', role, 'repo:', job.repo, '#' + job.number);

  let diff = '';
  if (job.event === 'pull_request' && event.pull_request) {
    const base = event.pull_request.base?.ref || 'main';
    if (/^[A-Za-z0-9._\/-]+$/.test(base)) {
      const stat = git(['diff', `origin/${base}...HEAD`, '--no-color', '--stat'], WORKSPACE);
      const full = git(['diff', `origin/${base}...HEAD`, '--no-color'], WORKSPACE);
      diff = `${stat}\n${full}`.slice(0, 40000);
    }
  }
  const thread = role === 'summarizer' ? await fetchThread(job) : '';
  const prompt = buildPrompt(job, role, { forgeUrl: SERVER_URL, lensDir: LENS_DIR, diff, thread });
  const promptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pollinator-'));
  const promptFile = path.join(promptDir, 'prompt.txt');
  fs.writeFileSync(promptFile, prompt, { mode: 0o600 });

  let transcript;
  if (MODEL) {
    log('agent:', role, 'model:', MODEL);
    const result = await runAgent(role, promptFile, WORKSPACE, job);
    transcript = result.transcript;
    if (result.code !== 0) {
      log('agent exited', result.code);
    }
  } else {
    transcript = `pollinator demo\nrole: ${role}\nrepo: ${job.repo}\n--- prompt (first 2000 bytes) ---\n${prompt.slice(0, 2000)}`;
    log('demo mode (OPENCODE_MODEL not set)');
  }

  const comment = formatComment({ role, job, transcript, publicUrl: SERVER_URL });
  if (DRY_RUN) {
    log('dry-run: not posting');
    console.log(comment);
    return { role, dryRun: true };
  }
  const result = await postComment(job, comment);
  log('comment:', result);
  return { role, comment: result };
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname);
if (isMain) {
  run(EVENT_PATH, EVENT_NAME).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
