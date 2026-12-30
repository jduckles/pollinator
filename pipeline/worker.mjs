#!/usr/bin/env node
// pollinator worker: serial loop draining the queue, one job at a time.
// The serial lane is the rate limit against the model servers.
// Node stdlib only.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { shellQuote, route, buildPrompt, apiBase, isPullRequest, senderOf, senderAllowed, modelFlag } from './lib.mjs';
import { formatComment } from './format.mjs';

const QUEUE = process.env.QUEUE_DIR || '/queue';
const INBOX = path.join(QUEUE, 'inbox');
const DONE = path.join(QUEUE, 'done');
const FAILED = path.join(QUEUE, 'failed');
const WORK = path.join(QUEUE, 'work');
const REPOS = process.env.REPOS_DIR || '/repos';
for (const d of [INBOX, DONE, FAILED, WORK, REPOS]) fs.mkdirSync(d, { recursive: true });

const GAP_MS = Math.max(1, Number(process.env.JOB_GAP_SECONDS || 5)) * 1000;
const DRY_RUN = process.env.DRY_RUN === '1';
// The worker runs inside the compose network, so it talks to the forge by
// service name; the CLI on the host uses FORGE_URL.
const FORGE_URL = (process.env.FORGE_INTERNAL_URL || process.env.FORGE_URL || '').replace(/\/+$/, '');
const FORGE_TOKEN = process.env.FORGE_TOKEN || '';
const LENS_DIR = process.env.LENS_DIR || '/lenses';
const TIMEOUT_MS = Number(process.env.DRIVER_TIMEOUT_SECONDS || 900) * 1000;
const DONE_KEEP = Number(process.env.DONE_KEEP || 200);
const ALLOWED_USERS = (process.env.ALLOWED_USERS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const MODEL = process.env.OPENCODE_MODEL || '';

const DRIVERS = {
  coder: process.env.CODER_CMD || '/drivers/demo.sh',
  reviewer: process.env.REVIEWER_CMD || '/drivers/demo.sh',
  summarizer: process.env.SUMMARIZER_CMD || '/drivers/demo.sh',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

function git(args, cwd) {
  const auth = FORGE_TOKEN
    ? ['-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`pollinator:${FORGE_TOKEN}`).toString('base64')}`]
    : [];
  return new Promise((resolve) => {
    const p = spawn('git', [...auth, ...args], { cwd, stdio: 'ignore' });
    p.on('close', resolve);
    p.on('error', () => resolve(1));
  });
}

function gitOutput(args, cwd) {
  const auth = FORGE_TOKEN
    ? ['-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`pollinator:${FORGE_TOKEN}`).toString('base64')}`]
    : [];
  return new Promise((resolve) => {
    const p = spawn('git', [...auth, ...args], { cwd });
    const out = [];
    p.stdout.on('data', (c) => out.push(c));
    p.on('close', () => resolve(Buffer.concat(out).toString('utf8')));
    p.on('error', () => resolve(''));
  });
}

function cloneUrl(job) {
  if (!job.repo) return null;
  // Keep the forge URL's scheme: compose uses http://forgejo:3000 inside.
  const base = FORGE_URL || 'https://github.com';
  // No credentials in the URL: they would persist in .git/config and leak via
  // backup. The token travels as an http.extraHeader per command instead.
  return `${base.replace(/\/+$/, '')}/${job.repo}.git`;
}

// Drivers run their own git commands (push, branch). A local credential
// helper reads FORGE_TOKEN from the process env at call time, so no secret
// lands on disk.
function configureDriverGit(dir) {
  const helper =
    '!f() { test "$1" = get || return; echo "username=${FORGE_GIT_USER:-pollinator}"; echo "password=${FORGE_TOKEN}"; }; f';
  return Promise.all([
    git(['config', '--local', 'user.name', 'pollinator'], dir),
    git(['config', '--local', 'user.email', 'pollinator@localhost'], dir),
    git(['config', '--local', 'credential.helper', helper], dir),
  ]);
}

async function ensureRepo(job) {
  const url = cloneUrl(job);
  if (!url) return { cwd: null, diff: '' };
  const dir = path.join(REPOS, job.repo);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  let ok;
  if (fs.existsSync(path.join(dir, '.git'))) {
    ok = (await git(['fetch', 'origin', '--prune'], dir)) === 0;
  } else {
    ok = (await git(['clone', url, dir], REPOS)) === 0;
  }
  if (!ok) {
    log('clone/fetch failed for', job.repo);
    return { cwd: null, diff: '' };
  }
  await configureDriverGit(dir);
  const branch = job.payload?.repository?.default_branch || 'main';
  let diff = '';
  if (isPullRequest(job) && job.number) {
    const prRef = `refs/pull/${job.number}/head`;
    const fetched = await git(
      ['fetch', 'origin', `+${prRef}:refs/remotes/origin/pr/${job.number}`],
      dir
    );
    if (fetched === 0) {
      await git(['checkout', '--force', `origin/pr/${job.number}`], dir);
      const baseSha = job.payload?.pull_request?.base?.sha;
      const range = baseSha ? `${baseSha}...HEAD` : `origin/${branch}...HEAD`;
      diff = await gitOutput(['diff', range, '--no-color', '--stat'], dir);
      const full = await gitOutput(['diff', range, '--no-color'], dir);
      diff = `${diff}\n${full}`;
    } else {
      await git(['checkout', branch], dir);
      await git(['reset', '--hard', `origin/${branch}`], dir);
    }
  } else {
    await git(['checkout', branch], dir);
    await git(['reset', '--hard', `origin/${branch}`], dir);
  }
  return { cwd: dir, diff: diff.slice(0, 40000) };
}

async function fetchThread(job) {
  const base = apiBase(FORGE_URL);
  if (!base || !FORGE_TOKEN || !job.repo || !job.number) return '';
  try {
    const res = await fetch(`${base}/repos/${job.repo}/issues/${job.number}/comments?per_page=100&limit=100`, {
      headers: { authorization: `Bearer ${FORGE_TOKEN}`, accept: 'application/json' },
    });
    if (!res.ok) return '';
    const arr = await res.json();
    if (!Array.isArray(arr)) return '';
    return arr
      .map((c) => `@${c.user?.login || c.user_name || '?'}: ${String(c.body || '').slice(0, 4000)}`)
      .join('\n\n')
      .slice(0, 30000);
  } catch {
    return '';
  }
}

async function fetchBotLogin() {
  const base = apiBase(FORGE_URL);
  if (!base || !FORGE_TOKEN) return null;
  try {
    const res = await fetch(`${base}/user`, {
      headers: { authorization: `Bearer ${FORGE_TOKEN}`, accept: 'application/json' },
    });
    if (!res.ok) return null;
    const j = await res.json();
    return j?.login || null;
  } catch {
    return null;
  }
}

function runDriver(cmdTemplate, job, role, promptFile, cwd) {
  const cmd = cmdTemplate
    .replaceAll('%PROMPT_FILE%', shellQuote(promptFile))
    .replaceAll('%REPO%', shellQuote(job.repo || ''))
    .replaceAll('%ROLE%', shellQuote(role))
    .replaceAll('%FORGE%', shellQuote(FORGE_URL))
    .replaceAll('%MODEL_FLAG%', modelFlag(MODEL));
  const logFile = path.join(WORK, `${job.id}.log`);
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      ROLE: role,
      PROMPT_FILE: promptFile,
      REPO: job.repo || '',
      JOB_NUMBER: String(job.number || ''),
      JOB_EVENT: job.event || '',
      MODEL: MODEL || '',
      FORGE_URL,
      FORGE_API: apiBase(FORGE_URL) || '',
      FORGE_TOKEN,
      JOB_FILE: path.join(WORK, `${job.id}.job.json`),
      LENS_DIR,
      DRY_RUN: DRY_RUN ? '1' : '0',
    };
    // detached: the driver may spawn grandchildren (sh -c "$(cat …)" cannot
    // exec-collapse); a timeout must kill the whole process group, not just
    // the wrapper.
    const p = spawn('sh', ['-c', cmd], { cwd: cwd || REPOS, env, detached: true });
    const out = fs.createWriteStream(logFile);
    let killed = false;
    let timer = null;
    if (TIMEOUT_MS > 0) {
      timer = setTimeout(() => {
        killed = true;
        try {
          process.kill(-p.pid, 'SIGKILL');
        } catch {
          try {
            p.kill('SIGKILL');
          } catch {}
        }
      }, TIMEOUT_MS);
    }
    p.stdout.pipe(out);
    p.stderr.pipe(out);
    p.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: killed ? 124 : code ?? -1, logFile });
    });
    p.on('error', (err) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, logFile, error: String(err) });
    });
  });
}

async function postComment(job, id, body) {
  const base = apiBase(FORGE_URL);
  if (!base || !FORGE_TOKEN || !job.repo || !job.number) return 'skipped (no forge/token/repo)';
  const marker = `<!-- pollinator:job=${id} -->`;
  const headers = {
    authorization: `Bearer ${FORGE_TOKEN}`,
    accept: 'application/json',
    'content-type': 'application/json',
  };
  const listUrl = `${base}/repos/${job.repo}/issues/${job.number}/comments?per_page=100&limit=100`;
  try {
    const existing = await fetch(listUrl, { headers: { authorization: `Bearer ${FORGE_TOKEN}`, accept: 'application/json' } });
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
      headers,
      body: JSON.stringify({ body: `${body}\n\n${marker}` }),
    });
    return res.ok ? 'posted' : `http ${res.status}`;
  } catch (err) {
    return `error: ${err.message}`;
  }
}

function tail(file, max = 65536) {
  try {
    const s = fs.statSync(file);
    const buf = Buffer.alloc(Math.min(s.size, max));
    const fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, buf.length, Math.max(0, s.size - buf.length));
    fs.closeSync(fd);
    return buf.toString('utf8');
  } catch {
    return '';
  }
}

function pruneDone() {
  try {
    const files = fs
      .readdirSync(DONE)
      .filter((f) => f.endsWith('.json'))
      .map((f) => path.join(DONE, f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const f of files.slice(DONE_KEEP)) fs.unlinkSync(f);
  } catch {}
}

async function processJob(jobFile, botLogin) {
  let job;
  try {
    job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
  } catch (err) {
    log('unreadable job', jobFile, String(err));
    fs.renameSync(jobFile, path.join(FAILED, path.basename(jobFile).replace(/\.claiming$/, '')));
    return;
  }
  const id = job.id || path.basename(jobFile);
  const record = `${id}.json`;
  // Keep a copy of the job for drivers: JOB_FILE points here, and the inbox
  // file is gone by spawn time.
  fs.writeFileSync(path.join(WORK, `${id}.job.json`), JSON.stringify(job, null, 2));
  const sender = senderOf(job);
  if (botLogin && sender && sender === botLogin) {
    log('skip self event', id, 'sender=' + sender);
    fs.writeFileSync(path.join(DONE, record), JSON.stringify({ id, skipped: 'self-event', at: new Date().toISOString() }, null, 2));
    return;
  }
  if (!senderAllowed(ALLOWED_USERS, job)) {
    log('skip not-allowed', id, 'sender=' + (sender || '?'));
    fs.writeFileSync(
      path.join(DONE, record),
      JSON.stringify({ id, skipped: 'not-allowed', sender, at: new Date().toISOString() }, null, 2)
    );
    return;
  }
  const role = route(job);
  if (!role) {
    log('no route for', id, '(labels:', (job.labels || []).join(',') || '-', ')');
    fs.renameSync(jobFile, path.join(DONE, record));
    return;
  }
  log('processing', id, 'role=' + role);
  if (MODEL) log('model', id, MODEL);
  const { cwd, diff } = await ensureRepo(job);
  const thread = role === 'summarizer' ? await fetchThread(job) : '';
  const promptFile = path.join(WORK, `${id}.prompt`);
  fs.writeFileSync(
    promptFile,
    buildPrompt(job, role, { forgeUrl: FORGE_URL, lensDir: LENS_DIR, diff, thread })
  );
  const { code, logFile, error } = await runDriver(DRIVERS[role], job, role, promptFile, cwd);
  const result = { id, role, exit: code, at: new Date().toISOString(), log: logFile, error: error || null };
  if (code === 0) {
    const transcript = tail(logFile);
    result.comment = DRY_RUN
      ? 'dry-run (not posted)'
      : await postComment(
          job,
          id,
          formatComment({ role, job, transcript, publicUrl: process.env.FORGE_URL || '' })
        );
    result.commentState = DRY_RUN ? 'dry-run' : result.comment;
    fs.writeFileSync(path.join(DONE, record), JSON.stringify(result, null, 2));
    log('done', id, 'exit=0', 'comment=' + result.commentState);
  } else {
    result.stderr = tail(logFile);
    // Keep the job fields so `pollinator retry` can requeue this file.
    fs.writeFileSync(
      path.join(FAILED, record),
      JSON.stringify(
        { ...job, _failed: { exit: code, at: result.at, log: logFile, error: error || null, stderr: result.stderr.slice(0, 8000) } },
        null,
        2
      )
    );
    log('FAILED', id, 'exit=' + code, '→ queue/failed/');
  }
}

let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });

async function main() {
  log(`pollinator worker up: gap=${GAP_MS / 1000}s dry_run=${DRY_RUN ? '1' : '0'} drivers=${Object.entries(DRIVERS).map(([k, v]) => k + '=' + v).join(' ')}`);
  const botLogin = await fetchBotLogin();
  if (botLogin) log('ignoring events from own forge user:', botLogin);
  log(
    ALLOWED_USERS.length
      ? 'allowed users: ' + ALLOWED_USERS.join(', ')
      : 'ALLOWED_USERS not set; all users allowed'
  );
  // Recover claims stranded by a crash mid-job.
  for (const f of fs.readdirSync(INBOX)) {
    if (!f.endsWith('.claiming')) continue;
    const orig = path.join(INBOX, f.slice(0, -'.claiming'.length));
    try {
      fs.renameSync(path.join(INBOX, f), orig);
      log('recovered stranded claim', f);
    } catch {}
  }
  while (!stopping) {
    const jobs = fs
      .readdirSync(INBOX)
      .filter((f) => f.endsWith('.json'))
      .map((f) => path.join(INBOX, f))
      .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
    if (jobs.length === 0) {
      await sleep(GAP_MS);
      continue;
    }
    // Claim by rename: a crash mid-job leaves the file claimed or back in
    // inbox; failed/ is the retry queue.
    const claimed = jobs[0] + '.claiming';
    try {
      fs.renameSync(jobs[0], claimed);
    } catch {
      await sleep(GAP_MS);
      continue;
    }
    try {
      await processJob(claimed, botLogin);
    } catch (err) {
      log('job error', path.basename(claimed), String(err));
      try {
        fs.renameSync(claimed, path.join(FAILED, path.basename(claimed).replace(/\.claiming$/, '')));
      } catch {}
    }
    try {
      fs.unlinkSync(claimed);
    } catch {}
    pruneDone();
  }
  log('worker stopping');
}

main();
