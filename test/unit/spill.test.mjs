// Issue #11: Copilot names shell-output spill files <ms>-copilot-tool-output-<pid>-<uuid>.txt,
// and a spill notice run_code does not read back must fail the call rather than reach the
// script as if it were the output.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { loadExtension, success, tempDataDir, tool } from './harness.mjs';

const written = [];
after(() => written.forEach((file) => rmSync(file, { force: true })));

const spillFile = (dir, name, text) => {
  const file = path.join(dir, name);
  writeFileSync(file, text);
  written.push(file);
  return file;
};
const notice = (file) => `Output too large to read at once (1.0 KB). Saved to: ${file}\nConsider using tools like rg (for searching) to examine portions of the output.`;
const shellSpillName = () => `${Date.now()}-copilot-tool-output-${process.pid}-${randomUUID()}.txt`;
const mcpSpillName = () => `${Date.now()}-copilot-tool-output-${randomBytes(4).toString('hex')}.txt`;
// The built-in shell tool, returning Copilot's spill notice for `file`.
const shellSpilling = (file) => tool({ name: 'powershell', run: () => success(notice(file)) });
const CATCH_SHELL = "try { return await builtin.powershell({ command: 'big' }); } catch (e) { return e.message; }";

describe('spill files run_code reads back', () => {
  it('should read back a shell output spill file named with a process id and a uuid', async () => {
    const file = spillFile(os.tmpdir(), shellSpillName(), 'line 1\nline 2');
    const ext = await loadExtension({ tools: [shellSpilling(file)] });

    const out = await ext.runCode(CATCH_SHELL);

    assert.equal(out.result, 'line 1\nline 2');
  });

  it('should read back an MCP spill file named with a hex id', async () => {
    const file = spillFile(os.tmpdir(), mcpSpillName(), '[1,2,3]');
    const ext = await loadExtension({ tools: [tool({ server: 'probe', name: 'list_items', run: () => success(notice(file)) })] });

    const out = await ext.runCode('return await probe.list_items({});');

    assert.deepEqual(out.result, [1, 2, 3]);
  });
});

describe('spill notices run_code does not read back', () => {
  it('should fail the call when the notice points outside the temp folder', async () => {
    const file = spillFile(tempDataDir(), shellSpillName(), 'planted-4471');
    const ext = await loadExtension({ tools: [shellSpilling(file)] });

    const out = await ext.runCode(CATCH_SHELL);

    assert.equal(out.result, `builtin.powershell spill-rejected: the result is a notice that output was saved to ${file}, and run_code reads saved output only from Copilot's spill files in ${os.tmpdir()}`);
  });

  it('should fail the call when the spill file cannot be read', async () => {
    const file = path.join(os.tmpdir(), shellSpillName());
    const ext = await loadExtension({ tools: [shellSpilling(file)] });

    const out = await ext.runCode(CATCH_SHELL);

    assert.match(out.result, /^builtin\.powershell spill-rejected: the result is a notice that output was saved to .+, which run_code could not read: ENOENT/);
  });

  it('should mark a rejected spill in the ledger trace', async () => {
    const file = spillFile(tempDataDir(), shellSpillName(), 'planted-4471');
    const ext = await loadExtension({ tools: [shellSpilling(file)] });

    await ext.runCode(CATCH_SHELL);

    assert.deepEqual(
      ext.ledger()[0].trace.map(({ fn, ok, type, spilled }) => ({ fn, ok, type, spilled })),
      [{ fn: 'builtin.powershell', ok: false, type: 'spill-rejected', spilled: 'rejected' }],
    );
  });
});
