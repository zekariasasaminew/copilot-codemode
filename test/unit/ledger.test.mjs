// Issue #6: the ledger must not keep plaintext copies of run results, or grow without bound.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readConfig } from '../../src/codemode/config.mjs';
import { loadExtension, success, tempDataDir, tool } from './harness.mjs';

const SECRET = 'sk_live_9f2c';
const getSecret = tool({ server: 'vault', name: 'get_secret', run: () => success({ value: SECRET }) });
const READ_SECRET = "const s = await vault.get_secret({ name: 'stripe' });\nconsole.log('got', s.value);\nreturn s;";
const SAVINGS = fileURLToPath(new URL('../../scripts/savings.mjs', import.meta.url));
// Over the 5 MB size at which the ledger moves to ledger.1.jsonl.
const FULL_LEDGER = `${JSON.stringify({ at: '2026-11-01T00:00:00.000Z', session: 'old', ok: true, calls: 1, keptChars: 10, returnedChars: 5, filler: 'x'.repeat(6 * 2 ** 20) })}\n`;

describe('ledger contents', () => {
  it('should leave out what the run returned', async () => {
    const ext = await loadExtension({ tools: [getSecret] });

    await ext.runCode(READ_SECRET);

    assert.doesNotMatch(readFileSync(readConfig({ CODEMODE_DATA_DIR: ext.dataDir }).files.ledger, 'utf8'), /sk_live/);
  });

  it('should leave out the error a failed run returned', async () => {
    const ext = await loadExtension({ tools: [getSecret] });

    await ext.runCode("const s = await vault.get_secret({ name: 'stripe' });\nthrow new Error(s.value);");

    assert.doesNotMatch(readFileSync(readConfig({ CODEMODE_DATA_DIR: ext.dataDir }).files.ledger, 'utf8'), /sk_live/);
  });

  it('should keep what the run returned when CODEMODE_LEDGER_FULL is 1', async () => {
    const ext = await loadExtension({ tools: [getSecret], env: { CODEMODE_LEDGER_FULL: '1' } });

    await ext.runCode(READ_SECRET);

    assert.match(ext.ledger()[0].returned, /sk_live_9f2c/);
  });
});

describe('ledger size', () => {
  it('should move a ledger over 5 MB to ledger.1.jsonl before appending', async () => {
    const dataDir = tempDataDir();
    const files = readConfig({ CODEMODE_DATA_DIR: dataDir }).files;
    writeFileSync(files.ledger, FULL_LEDGER);
    const ext = await loadExtension({ tools: [getSecret], dataDir });

    await ext.runCode('return 1;');

    assert.deepEqual(
      { rotated: existsSync(files.ledgerRotated), runs: ext.ledger().length },
      { rotated: true, runs: 1 },
    );
  });

  it('should count the runs in ledger.1.jsonl in the savings summary', async () => {
    const dataDir = tempDataDir();
    const files = readConfig({ CODEMODE_DATA_DIR: dataDir }).files;
    writeFileSync(files.ledgerRotated, FULL_LEDGER);
    writeFileSync(files.ledger, `${JSON.stringify({ at: '2026-11-02T00:00:00.000Z', session: 'new', ok: true, calls: 2, keptChars: 20, returnedChars: 5 })}\n`);

    const summary = execFileSync(process.execPath, [SAVINGS, '--dir', dataDir], { encoding: 'utf8' });

    assert.match(summary, /^runs {12}2 \(0 failed\) in 2 sessions$/m);
  });
});
