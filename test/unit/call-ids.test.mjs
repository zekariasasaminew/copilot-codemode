// Issue #10: inner calls carry a call id tied to the run_code call that made them.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadExtension, loadGuide, success, tool } from './harness.mjs';

const getItem = tool({ server: 'probe', name: 'get_item', run: () => success({ id: 1 }) });
const TWO_CALLS = 'await probe.get_item({ id: 1 });\nawait probe.get_item({ id: 2 });\nreturn null;';

describe('inner call ids', () => {
  it('should pass each inner call the run_code call id and its number in the run', async () => {
    const ext = await loadExtension({ tools: [getItem] });

    await ext.runCode(TWO_CALLS);

    assert.deepEqual(
      ext.calls.map((c) => c.toolCallId),
      ['call-1/1', 'call-1/2'],
    );
  });

  it('should record each inner call id in the ledger trace', async () => {
    const ext = await loadExtension({ tools: [getItem] });

    await ext.runCode(TWO_CALLS);

    assert.deepEqual(
      ext.ledger()[0].trace.map((t) => t.toolCallId),
      ['call-1/1', 'call-1/2'],
    );
  });
});

describe('guide and inner calls', () => {
  // Three calls to one MCP tool in a turn would earn a nudge if the guide counted them.
  const nudgesAfterThreeCalls = async (toolCallIds) => {
    const guide = await loadGuide({ tools: [getItem] });
    for (const toolCallId of toolCallIds) await guide.preToolUse({ toolName: 'probe-get_item', toolCallId, toolArgs: {} });
    return guide.guideEvents().filter((e) => e.event === 'nudge');
  };

  it('should not count calls made from inside run_code', async () => {
    const nudges = await nudgesAfterThreeCalls(['call-1/1', 'call-1/2', 'call-1/3']);

    assert.deepEqual(nudges, []);
  });

  it('should not count calls with the direct- id of older runtimes', async () => {
    const nudges = await nudgesAfterThreeCalls(['direct-probe-get_item', 'direct-probe-get_item', 'direct-probe-get_item']);

    assert.deepEqual(nudges, []);
  });

  it('should nudge after three direct calls to one MCP tool', async () => {
    const nudges = await nudgesAfterThreeCalls(['toolu_1', 'toolu_2', 'toolu_3']);

    assert.deepEqual(
      nudges.map((e) => e.what),
      ['3 calls to probe.get_item'],
    );
  });
});
