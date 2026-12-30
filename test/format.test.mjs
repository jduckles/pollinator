import test from 'node:test';
import assert from 'node:assert/strict';
import { formatComment, parseSteps, stripAnsi } from '../pipeline/format.mjs';

const CODER = `\u001b[0m
> coder \u00b7 test-model
\u001b[0m$ \u001b[0mgit status
On branch main
nothing to commit
> coder \u00b7 test-model
\u001b[0m\u2190 \u001b[0mWrite HELLO.md
Created file successfully: HELLO.md
> coder \u00b7 test-model
Done. PR #4 is open.

**Change**: Added \`HELLO.md\`.
`;

const REVIEWER = `> reviewer \u00b7 test-model
$ git diff HEAD~1
diff --git a/note.txt b/note.txt
+hello
> reviewer \u00b7 test-model
# Review

Approve. No findings.
`;

test('parseSteps reads role, model, body; strips ANSI', () => {
  const steps = parseSteps(CODER);
  assert.equal(steps.length, 3);
  assert.equal(steps[0].role, 'coder');
  assert.equal(steps[0].model, 'test-model');
  assert.ok(!stripAnsi(CODER).includes('\u001b'));
});

test('coder comment leads with final answer, collapses activity', () => {
  const out = formatComment({
    role: 'coder',
    job: { event: 'issues', number: 3, labels: ['auto/agent'] },
    transcript: CODER,
  });
  assert.match(out, /^### Coder · Issue #3/);
  assert.match(out, /\*coder · test-model\*/);
  assert.ok(out.includes('Done. PR #4 is open.'));
  assert.ok(out.includes('<details>'));
  assert.match(out, /<summary>Activity \(2 steps\)<\/summary>/);
  assert.match(out, /\$ git status/);
  assert.ok(!out.includes('\u001b'));
});

test('reviewer comment names lenses and keeps review on top', () => {
  const out = formatComment({
    role: 'reviewer',
    job: { event: 'pull_request', number: 2, labels: ['lens/kiss', 'lens/arch'] },
    transcript: REVIEWER,
  });
  assert.match(out, /^### Review · PR #2/);
  assert.match(out, /\*Lenses: kiss, arch\*/);
  assert.ok(out.includes('# Review\n\nApprove.'));
  assert.ok(out.indexOf('# Review') < out.indexOf('<details>'));
});

test('plain driver output still renders under a heading', () => {
  const out = formatComment({ role: 'coder', job: { number: 1 }, transcript: 'demo driver says hi' });
  assert.match(out, /^### Coder · Issue #1/);
  assert.ok(out.includes('demo driver says hi'));
});

test('activity containing backticks gets a longer fence', () => {
  const raw = '> coder \u00b7 m\n$ echo "```"\n```\n> coder \u00b7 m\nDone.';
  const out = formatComment({ role: 'coder', job: { number: 1 }, transcript: raw });
  assert.ok(out.includes('````text'));
});

test('internal forge links are rewritten to the public URL', () => {
  const raw = '> coder \u00b7 m\nPR: http://localhost:3000/o/r/pulls/4';
  const out = formatComment({
    role: 'coder',
    job: { number: 4 },
    transcript: raw,
    publicUrl: 'https://forge.example.org',
  });
  assert.ok(out.includes('https://forge.example.org/o/r/pulls/4'));
  assert.ok(!out.includes('localhost:3000'));
});
