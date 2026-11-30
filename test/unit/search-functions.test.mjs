import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadExtension, success, tool } from './harness.mjs';

const getItem = tool({
  server: 'probe',
  name: 'get_item',
  description: 'Get one work item.',
  schema: { type: 'object', properties: { id: { type: 'integer', description: 'Item id' } }, required: ['id'] },
  run: () => success({ id: 1, owner: 'ana' }),
});
const view = tool({ name: 'view', description: 'Read a file.' });
const unlisted = tool({ name: 'task', description: 'Not offered to scripts.' });

const loadProbe = () => loadExtension({ tools: [getItem, view, unlisted] });

describe('search_functions', () => {
  it('should list namespaces with built-in tools under builtin', async () => {
    const ext = await loadProbe();

    const out = await ext.searchFunctions({ query: '' });

    assert.equal(out, '// Namespaces: probe (1), builtin (1)\n// Pass a query such as "list pull requests" to get signatures.');
  });

  it('should declare a matching function with its parameters before its return shape is known', async () => {
    const ext = await loadProbe();

    const out = await ext.searchFunctions({ query: 'get item' });

    assert.equal(
      out,
      '// Namespaces: probe (1), builtin (1)\n\n/**\n * Get one work item.\n * Return shape not learned yet: inspect a small sample first.\n */\nprobe.get_item(input: {\n  /** Item id */\n  id: number;\n}): Promise<unknown>;',
    );
  });

  it('should declare the return shape learned from an earlier call', async () => {
    const ext = await loadProbe();
    await ext.runCode('return await probe.get_item({ id: 1 });');

    const out = await ext.searchFunctions({ query: 'get item' });

    assert.match(out, /\): Promise<\{ id: number; owner: string \}>;$/);
  });
});
