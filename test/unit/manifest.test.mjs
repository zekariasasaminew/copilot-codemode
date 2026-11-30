// Issue #7: the run_code description is the only place the model learns about $last and
// state before it needs them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const manifest = JSON.parse(readFileSync(new URL('../../extensions/codemode/extension.json', import.meta.url), 'utf8'));
const runCodeDescription = manifest.tools.find((t) => t.name === 'run_code').description;

describe('run_code description', () => {
  it('should say that the full value of a truncated result stays in $last', () => {
    assert.match(runCodeDescription, /the full value stays in `\$last`/);
  });

  it('should say that state persists between runs', () => {
    assert.match(runCodeDescription, /`state` persists between runs/);
  });
});
