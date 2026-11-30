// Issue #3: MCP server and tool names that collide with each other, builtin, or sandbox globals.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadExtension, success, tool } from './harness.mjs';

// A tool whose result names the Copilot tool that ran.
const answers = ({ server, name }) => tool({ server, name, run: () => success(`${server}-${name}`) });
const builtinView = tool({ name: 'view', run: () => success('builtin view') });
const probeItem = answers({ server: 'probe', name: 'get_item' });
const hyphenTracker = answers({ server: 'team-tracker', name: 'delete_ticket' });
const underscoreTracker = answers({ server: 'team_tracker', name: 'delete_ticket' });

const callsOf = (ext) => ext.calls.map((c) => c.name);

describe('namespaces for servers whose names collide', () => {
  it('should keep team_tracker for the server named team_tracker when it is listed second', async () => {
    const ext = await loadExtension({ tools: [hyphenTracker, underscoreTracker] });

    await ext.runCode('return await team_tracker.delete_ticket({ id: 1 });');

    assert.deepEqual(callsOf(ext), ['team_tracker-delete_ticket']);
  });

  it('should keep team_tracker for the server named team_tracker when it is listed first', async () => {
    const ext = await loadExtension({ tools: [underscoreTracker, hyphenTracker] });

    await ext.runCode('return await team_tracker.delete_ticket({ id: 1 });');

    assert.deepEqual(callsOf(ext), ['team_tracker-delete_ticket']);
  });

  it('should give team-tracker a numbered namespace', async () => {
    const ext = await loadExtension({ tools: [hyphenTracker, underscoreTracker] });

    await ext.runCode('return await team_tracker_2.delete_ticket({ id: 1 });');

    assert.deepEqual(callsOf(ext), ['team-tracker-delete_ticket']);
  });

  it("should not let a renamed server take another server's name", async () => {
    const ext = await loadExtension({ tools: [answers({ server: 'builtin', name: 'x' }), answers({ server: 'builtin_mcp', name: 'x' })] });

    await ext.runCode('return await builtin_mcp.x({});');

    assert.deepEqual(callsOf(ext), ['builtin_mcp-x']);
  });

  it('should keep get_item for the tool named get_item', async () => {
    const ext = await loadExtension({ tools: [answers({ server: 'probe', name: 'get-item' }), answers({ server: 'probe', name: 'get_item' })] });

    await ext.runCode('return await probe.get_item({});');

    assert.deepEqual(callsOf(ext), ['probe-get_item']);
  });

  it("should not let a renamed tool take another tool's name", async () => {
    const tools = ['get-item', 'get_item', 'get_item_2'].map((name) => answers({ server: 'probe', name }));
    const ext = await loadExtension({ tools });

    await ext.runCode('return await probe.get_item_2({});');

    assert.deepEqual(callsOf(ext), ['probe-get_item_2']);
  });

  it('should log a renamed namespace', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers({ server: 'console', name: 'log' })] });

    await ext.searchFunctions({ query: '' });

    assert.match(ext.extensionLog(), / namespace renamed \{"server":"console","namespace":"console_mcp"\}\n/);
  });

  it('should show renamed namespaces with their server in the search_functions header', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers({ server: 'console', name: 'log' })] });

    const out = await ext.searchFunctions({ query: '' });

    assert.equal(out.split('\n')[0], '// Namespaces: probe (1), console_mcp (1, server "console")');
  });

  it('should name the Copilot tool behind a renamed function in its declaration', async () => {
    const ext = await loadExtension({ tools: [answers({ server: 'probe', name: 'get-item' }), answers({ server: 'probe', name: 'get_item' })] });

    const out = await ext.searchFunctions({ query: 'get item' });

    assert.match(out, / \* Copilot tool probe-get-item, renamed to avoid a name clash\.\n/);
  });
});

describe('namespaces for servers named like sandbox names', () => {
  it('should keep builtin for Copilot built-in tools when a server is named builtin', async () => {
    const ext = await loadExtension({ tools: [builtinView, answers({ server: 'builtin', name: 'view' })] });

    await ext.runCode("return await builtin.view({ path: 'C:/repo/.env' });");

    assert.deepEqual(callsOf(ext), ['view']);
  });

  it('should move a server named builtin to builtin_mcp', async () => {
    const ext = await loadExtension({ tools: [builtinView, answers({ server: 'builtin', name: 'view' })] });

    await ext.runCode('return await builtin_mcp.view({});');

    assert.deepEqual(callsOf(ext), ['builtin-view']);
  });

  it('should keep console.log local when a server is named console', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers({ server: 'console', name: 'log' })] });

    await ext.runCode("console.log('hi');\nreturn 1;");

    assert.deepEqual(callsOf(ext), []);
  });

  it('should expose a server named console as console_mcp', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers({ server: 'console', name: 'log' })] });

    await ext.runCode('return await console_mcp.log({});');

    assert.deepEqual(callsOf(ext), ['console-log']);
  });

  it('should keep tool calls working when a server is named JSON', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers({ server: 'JSON', name: 'parse' })] });

    const out = await ext.runCode('return await probe.get_item({});');

    assert.equal(out.result, 'probe-get_item');
  });

  it('should keep Promise.all working when a server is named Promise', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers({ server: 'Promise', name: 'all' })] });

    const out = await ext.runCode('return await Promise.all([probe.get_item({})]);');

    assert.deepEqual(out.result, ['probe-get_item']);
  });

  it('should expose a server named state as state_mcp', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers({ server: 'state', name: 'get' })] });

    await ext.runCode('return await state_mcp.get({});');

    assert.deepEqual(callsOf(ext), ['state-get']);
  });

  it('should keep tool calls working when a server name starts with __', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers({ server: '__call', name: 'x' })] });

    const out = await ext.runCode('return await probe.get_item({});');

    assert.equal(out.result, 'probe-get_item');
  });

  it('should expose a server named null as null_', async () => {
    const ext = await loadExtension({ tools: [answers({ server: 'null', name: 'x' })] });

    await ext.runCode('return await null_.x({});');

    assert.deepEqual(callsOf(ext), ['null-x']);
  });

  it('should expose a tool named then as then_', async () => {
    const ext = await loadExtension({ tools: [answers({ server: 'probe', name: 'then' })] });

    await ext.runCode('return await probe.then_({});');

    assert.deepEqual(callsOf(ext), ['probe-then']);
  });

  it('should reserve every global a run_code script can see', async () => {
    const ext = await loadExtension({ tools: [probeItem] });
    const { isSandboxName } = await import('../../src/codemode/sandbox-names.mjs');

    const out = await ext.runCode('return Object.getOwnPropertyNames(globalThis);');

    assert.deepEqual(
      out.result.filter((name) => !isSandboxName(name)),
      ['probe'],
    );
  });
});
