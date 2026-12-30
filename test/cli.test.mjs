import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

test('cli api_for parses forgejo URLs and GitHub paths', () => {
  const out = execFileSync(
    'sh',
    [
      '-c',
      'POLLINATOR_LIB=1 . ./pollinator; api_for http://forgejo:3000/owner/demo; api_for owner/repo; api_for github.com/owner/repo',
    ],
    { cwd: ROOT, encoding: 'utf8' }
  );
  const [forgejo, github, githubShorthand] = out.trim().split('\n');
  assert.equal(forgejo, 'http://forgejo:3000/api/v1 owner/demo');
  assert.equal(github, 'https://api.github.com owner/repo');
  assert.equal(githubShorthand, 'https://api.github.com owner/repo');
});
