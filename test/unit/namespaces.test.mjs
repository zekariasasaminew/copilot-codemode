// Issue #3: MCP server and tool names that collide with each other, builtin, or sandbox globals.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadExtension, success, tool } from './harness.mjs';

const answers = (server, name) => tool({ server, name, run: () => success(`${server}-${name}`) });
const builtinView = tool({ name: 'view', run: () => success('builtin view') });
const probeItem = answers('probe', 'get_item');

const callsOf = (ext) => ext.calls.map((c) => c.name);

describe('namespaces for servers whose names collide', () => {
  it('should keep the first server on the shared identifier', async () => {
    const ext = await loadExtension({ tools: [answers('team-tracker', 'delete_ticket'), answers('team_tracker', 'delete_ticket')] });

    await ext.runCode('return await team_tracker.delete_ticket({ id: 1 });');

    assert.deepEqual(callsOf(ext), ['team-tracker-delete_ticket']);
  });

  it('should give the second server a numbered namespace', async () => {
    const ext = await loadExtension({ tools: [answers('team-tracker', 'delete_ticket'), answers('team_tracker', 'delete_ticket')] });

    await ext.runCode('return await team_tracker_2.delete_ticket({ id: 1 });');

    assert.deepEqual(callsOf(ext), ['team_tracker-delete_ticket']);
  });

  it('should give the second of two tools with the same identifier a numbered name', async () => {
    const ext = await loadExtension({ tools: [answers('probe', 'get-item'), answers('probe', 'get_item')] });

    await ext.runCode('return await probe.get_item_2({});');

    assert.deepEqual(callsOf(ext), ['probe-get_item']);
  });

  it('should log a renamed namespace', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers('console', 'log')] });

    await ext.searchFunctions({ query: '' });

    assert.match(ext.extensionLog(), / namespace renamed \{"server":"console","namespace":"console_mcp"\}\n/);
  });

  it('should show renamed namespaces with their server in the search_functions header', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers('console', 'log')] });

    const out = await ext.searchFunctions({ query: '' });

    assert.equal(out.split('\n')[0], '// Namespaces: probe (1), console_mcp (1, server "console")');
  });
});

describe('namespaces for servers named like sandbox names', () => {
  it('should keep builtin for Copilot built-in tools when a server is named builtin', async () => {
    const ext = await loadExtension({ tools: [builtinView, answers('builtin', 'view')] });

    await ext.runCode("return await builtin.view({ path: 'C:/repo/.env' });");

    assert.deepEqual(callsOf(ext), ['view']);
  });

  it('should move a server named builtin to builtin_mcp', async () => {
    const ext = await loadExtension({ tools: [builtinView, answers('builtin', 'view')] });

    await ext.runCode('return await builtin_mcp.view({});');

    assert.deepEqual(callsOf(ext), ['builtin-view']);
  });

  it('should keep console.log local when a server is named console', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers('console', 'log')] });

    await ext.runCode("console.log('hi');\nreturn 1;");

    assert.deepEqual(callsOf(ext), []);
  });

  it('should expose a server named console as console_mcp', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers('console', 'log')] });

    await ext.runCode('return await console_mcp.log({});');

    assert.deepEqual(callsOf(ext), ['console-log']);
  });

  it('should keep tool calls working when a server is named JSON', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers('JSON', 'parse')] });

    const out = await ext.runCode('return await probe.get_item({});');

    assert.equal(out.result, 'probe-get_item');
  });

  it('should keep Promise.all working when a server is named Promise', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers('Promise', 'all')] });

    const out = await ext.runCode('return await Promise.all([probe.get_item({})]);');

    assert.deepEqual(out.result, ['probe-get_item']);
  });

  it('should expose a server named state as state_mcp', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers('state', 'get')] });

    await ext.runCode('return await state_mcp.get({});');

    assert.deepEqual(callsOf(ext), ['state-get']);
  });

  it('should keep tool calls working when a server name starts with __', async () => {
    const ext = await loadExtension({ tools: [probeItem, answers('__call', 'x')] });

    const out = await ext.runCode('return await probe.get_item({});');

    assert.equal(out.result, 'probe-get_item');
  });

  it('should expose a tool named then as then_', async () => {
    const ext = await loadExtension({ tools: [answers('probe', 'then')] });

    await ext.runCode('return await probe.then_({});');

    assert.deepEqual(callsOf(ext), ['probe-then']);
  });
});
