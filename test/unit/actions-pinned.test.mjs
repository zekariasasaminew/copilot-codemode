import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const WORKFLOWS_DIR = fileURLToPath(new URL('../../.github/workflows/', import.meta.url));
const ACTIONS_DIR = fileURLToPath(new URL('../../.github/actions/', import.meta.url));
const USES_REF = /uses:\s*(\S+)/;
const COMMIT_SHA_REF = /@[0-9a-f]{40}$/;

const actionFiles = () => [
  ...readdirSync(WORKFLOWS_DIR).map((f) => path.join(WORKFLOWS_DIR, f)),
  ...readdirSync(ACTIONS_DIR).map((d) => path.join(ACTIONS_DIR, d, 'action.yml')),
];
const usesRefs = (file) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.match(USES_REF)?.[1])
    .filter(Boolean);
const isLocalAction = (ref) => ref.startsWith('./');
const isPinnedToCommit = (ref) => COMMIT_SHA_REF.test(ref);

const unpinnedActions = () =>
  actionFiles()
    .flatMap(usesRefs)
    .filter((ref) => !isLocalAction(ref) && !isPinnedToCommit(ref));

describe('GitHub Actions', () => {
  it('should pin every action from another repository to a commit SHA', () => {
    assert.deepEqual(unpinnedActions(), []);
  });
});
