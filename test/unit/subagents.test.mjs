// Issue #5: a subagent restricted by its tools list must not reach other tools through run_code.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadExtension, success, tool } from './harness.mjs';

const AGENT = 'agent-1';
const listItems = tool({ server: 'probe', name: 'list_items', run: () => success(['a']) });
const writeItem = tool({ server: 'probe', name: 'write_item', run: () => success({ ok: true }) });
const view = tool({ name: 'view', run: () => success('file text') });
const grep = tool({ name: 'grep', run: () => success('match') });
// A built-in tool whose result is its own name.
const builtinTool = (name) => tool({ name, run: () => success(name) });
const TRY_WRITE = 'try { return await probe.write_item({ id: 9 }); } catch (e) { return e.message; }';
const UNKNOWN_AGENT = 'run_code does not know which tools subagent agent-9 may use, so it will not run.';

// The extension with `tools` offered, after Copilot selected a subagent AGENT with `agentTools`
// (null means every tool).
async function withSubagent(agentTools, { tools = [listItems, writeItem, view, grep] } = {}) {
  const ext = await loadExtension({ tools });
  ext.emit({ type: 'subagent.selected', agentId: AGENT, data: { agentName: 'readonly', agentDisplayName: 'readonly', tools: agentTools } });
  return ext;
}

describe('run_code in a subagent', () => {
  it('should refuse a tool missing from the subagent tool list', async () => {
    const ext = await withSubagent(['run_code', 'probe/list_items']);

    const out = await ext.runCode(TRY_WRITE, { agentId: AGENT });

    assert.equal(out.result, 'Unknown function probe.write_item. probe has: list_items');
  });

  it('should run a tool listed as server/tool', async () => {
    const ext = await withSubagent(['run_code', 'probe/list_items']);

    const out = await ext.runCode('return await probe.list_items({});', { agentId: AGENT });

    assert.deepEqual(out.result, ['a']);
  });

  it('should run a tool listed by its Copilot name', async () => {
    const ext = await withSubagent(['run_code', 'probe-write_item']);

    const out = await ext.runCode(TRY_WRITE, { agentId: AGENT });

    assert.deepEqual(out.result, { ok: true });
  });

  it("should run any of a server's tools listed as server/*", async () => {
    const ext = await withSubagent(['run_code', 'probe/*']);

    const out = await ext.runCode(TRY_WRITE, { agentId: AGENT });

    assert.deepEqual(out.result, { ok: true });
  });

  it('should run every tool for a subagent whose tool list is null', async () => {
    const ext = await withSubagent(null);

    const out = await ext.runCode(TRY_WRITE, { agentId: AGENT });

    assert.deepEqual(out.result, { ok: true });
  });

  it('should run a built-in tool listed by its alias', async () => {
    const ext = await withSubagent(['run_code', 'read']);

    const out = await ext.runCode("return await builtin.view({ path: 'a.txt' });", { agentId: AGENT });

    assert.equal(out.result, 'file text');
  });

  it('should refuse a built-in tool its alias does not cover', async () => {
    const ext = await withSubagent(['run_code', 'read']);

    const out = await ext.runCode("try { return await builtin.grep({ pattern: 'x' }); } catch (e) { return e.message; }", { agentId: AGENT });

    assert.equal(out.result, 'Unknown function builtin.grep. builtin has: view');
  });

  it('should refuse to run for a subagent whose tool list it never saw', async () => {
    const ext = await withSubagent(['run_code']);

    const out = await ext.runCode('return 1;', { agentId: 'agent-9' });

    assert.equal(out.error, UNKNOWN_AGENT);
  });

  it('should refuse to run for a subagent that has completed', async () => {
    const ext = await withSubagent(['run_code']);
    ext.emit({ type: 'subagent.completed', agentId: AGENT, data: {} });

    const out = await ext.runCode('return 1;', { agentId: AGENT });

    assert.equal(out.error, 'run_code does not know which tools subagent agent-1 may use, so it will not run.');
  });
});

describe('run_code in a built-in subagent', () => {
  const started = (agentType) => ({ type: 'subagent.started', agentId: AGENT, data: { agentType, agentName: agentType } });

  it('should run every tool for a general-purpose subagent, which Copilot never selects', async () => {
    const ext = await loadExtension({ tools: [listItems, writeItem] });
    ext.emit(started('general-purpose'));

    const out = await ext.runCode(TRY_WRITE, { agentId: AGENT });

    assert.deepEqual(out.result, { ok: true });
  });

  it('should run every tool for a task subagent, which Copilot never selects', async () => {
    const ext = await loadExtension({ tools: [listItems, writeItem] });
    ext.emit(started('task'));

    const out = await ext.runCode(TRY_WRITE, { agentId: AGENT });

    assert.deepEqual(out.result, { ok: true });
  });

  it('should refuse a started subagent of another type until Copilot selects its tools', async () => {
    const ext = await loadExtension({ tools: [listItems, writeItem] });
    ext.emit(started('explore'));

    const out = await ext.runCode('return 1;', { agentId: AGENT });

    assert.equal(out.error, 'run_code does not know which tools subagent agent-1 may use, so it will not run.');
  });
});

describe('custom agent tool aliases', () => {
  // Each row lists one alias and a built-in tool it must allow inside run_code.
  const ROWS = [
    { alias: 'Bash', call: 'powershell' },
    { alias: 'shell', call: 'bash' },
    { alias: 'Write', call: 'create' },
    { alias: 'MultiEdit', call: 'edit' },
    { alias: 'Grep', call: 'glob' },
    { alias: 'NotebookRead', call: 'view' },
    { alias: 'WebFetch', call: 'web_fetch' },
  ];
  const builtins = ['powershell', 'bash', 'create', 'edit', 'glob', 'view', 'web_fetch'].map(builtinTool);

  for (const { alias, call } of ROWS) {
    it(`should let an agent listing ${alias} call builtin.${call}`, async () => {
      const ext = await withSubagent(['run_code', alias], { tools: builtins });

      const out = await ext.runCode(`return await builtin.${call}({});`, { agentId: AGENT });

      assert.equal(out.result, call);
    });
  }
});

describe('run_code in a subagent selected before the extension started', () => {
  // Copilot starts the extension on the first run_code call, so a subagent making that call
  // was selected before the extension could listen.
  const selected = { type: 'subagent.selected', agentId: AGENT, data: { agentName: 'readonly', agentDisplayName: 'readonly', tools: ['run_code', 'probe/list_items'] } };

  it('should take the subagent tool list from the session history', async () => {
    const ext = await loadExtension({ tools: [listItems, writeItem], history: [selected] });

    const out = await ext.runCode(TRY_WRITE, { agentId: AGENT });

    assert.equal(out.result, 'Unknown function probe.write_item. probe has: list_items');
  });

  it('should refuse a subagent that completed before the extension started', async () => {
    const ext = await loadExtension({ tools: [listItems, writeItem], history: [selected, { type: 'subagent.completed', agentId: AGENT, data: {} }] });

    const out = await ext.runCode('return 1;', { agentId: AGENT });

    assert.equal(out.error, 'run_code does not know which tools subagent agent-1 may use, so it will not run.');
  });
});

describe('search_functions in a subagent', () => {
  it('should list only the subagent tools', async () => {
    const ext = await withSubagent(['search_functions', 'probe/list_items']);

    const out = await ext.searchFunctions({ query: '' }, { agentId: AGENT });

    assert.equal(out.split('\n')[0], '// Namespaces: probe (1)');
  });

  it('should refuse a subagent whose tool list it never saw', async () => {
    const ext = await withSubagent(['search_functions']);

    const out = await ext.searchFunctions({ query: '' }, { agentId: 'agent-9' });

    assert.deepEqual(out, { resultType: 'failure', textResultForLlm: UNKNOWN_AGENT, error: UNKNOWN_AGENT });
  });
});

describe('state and $last across agents', () => {
  it("should not show the main agent's state to a subagent", async () => {
    const ext = await withSubagent(null);
    await ext.runCode('state.secret = 1;\nreturn 1;');

    const out = await ext.runCode('return typeof state.secret;', { agentId: AGENT });

    assert.equal(out.result, 'undefined');
  });

  it("should not show the main agent's $last to a subagent", async () => {
    const ext = await withSubagent(null);
    await ext.runCode('return [1, 2, 3];');

    const out = await ext.runCode('return $last;', { agentId: AGENT });

    assert.equal(out.result, null);
  });

  it('should keep state for the same subagent across its runs', async () => {
    const ext = await withSubagent(null);
    await ext.runCode('state.n = 41;\nreturn 1;', { agentId: AGENT });

    const out = await ext.runCode('return state.n + 1;', { agentId: AGENT });

    assert.equal(out.result, 42);
  });
});
