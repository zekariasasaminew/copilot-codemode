import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const GITHUB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.github');
const COMMIT_SHA_REF = /@[0-9a-f]{40}$/;

// Every workflow file and local composite action under .github.
const actionFiles = () => [
  ...readdirSync(path.join(GITHUB_DIR, 'workflows')).map((f) => path.join(GITHUB_DIR, 'workflows', f)),
  ...readdirSync(path.join(GITHUB_DIR, 'actions')).map((d) => path.join(GITHUB_DIR, 'actions', d, 'action.yml')),
];

// `uses:` references to another repository's action that are not pinned to a commit SHA.
const unpinnedActions = () =>
  actionFiles().flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .map((line) => line.match(/uses:\s*(\S+)/)?.[1])
      .filter((ref) => ref && !ref.startsWith('./') && !COMMIT_SHA_REF.test(ref)),
  );

describe('GitHub Actions', () => {
  it('should pin every action from another repository to a commit SHA', () => {
    assert.deepEqual(unpinnedActions(), []);
  });
});
