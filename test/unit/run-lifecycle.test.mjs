// Issue #1: a run that ends with tool calls still in flight or queued.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { denied, loadExtension, sleep, success, tool } from './harness.mjs';

const CALL_MS = 100;
// Long enough for every call a run left queued to have started, if anything still starts them.
const QUIET_MS = 800;

const writeItem = tool({ server: 'probe', name: 'write_item', delayMs: CALL_MS, run: () => success({ ok: true }) });
const lockedItem = tool({ server: 'probe', name: 'locked_item', run: () => denied('The user rejected this tool call') });
const slowItem = tool({ server: 'probe', name: 'slow_item', delayMs: 200, run: () => success({ ok: true }) });

// 50 writes in one Promise.all; the third goes to a tool that denies it, so Promise.all
// rejects while 8 calls are in flight and 41 are queued.
const FAN_OUT_WITH_DENIAL = 'await Promise.all(Array.from({ length: 50 }, (_, i) => (i === 2 ? probe.locked_item({ id: i }) : probe.write_item({ id: i }))));\nreturn "done";';
// 40 writes: 5 rounds of 8 at CALL_MS each.
const FAN_OUT = 'await Promise.all(Array.from({ length: 40 }, (_, i) => probe.write_item({ id: i })));\nreturn "done";';

// A tool that aborts the run_code call's invocation signal when the script calls it, so a
// test can cancel a run at a known point.
function cancelTool() {
  const controller = new AbortController();
  const cancelRun = tool({
    server: 'probe',
    name: 'cancel_run',
    run: () => {
      controller.abort();
      return success(null);
    },
  });
  return { signal: controller.signal, cancelRun };
}
// cancel_run takes the first slot and 7 writes the rest, so 33 writes are queued when it cancels.
const CANCEL_DURING_FAN_OUT = 'await Promise.all([probe.cancel_run({}), ...Array.from({ length: 40 }, (_, i) => probe.write_item({ id: i }))]);\nreturn "done";';

// Runs `code` once, then waits QUIET_MS and collects the inner calls that started after
// run_code returned.
async function runToEnd(code, { env, signal, extraTools = [], metadataDelayMs } = {}) {
  const ext = await loadExtension({ tools: [writeItem, lockedItem, slowItem, ...extraTools], env, metadataDelayMs });
  const out = await ext.runCode(code, { signal });
  const returnedAt = Date.now();
  await sleep(QUIET_MS);
  return { ext, out, lateCalls: ext.callsStartedAfter(returnedAt) };
}

describe('run_code when a rejected Promise.all leaves calls pending', { concurrency: true }, () => {
  it("should fail with the denied call's error", async () => {
    const { out } = await runToEnd(FAN_OUT_WITH_DENIAL);

    assert.match(out.error, /^Error: probe\.locked_item denied: The user rejected this tool call\n/);
  });

  it('should start no inner call after run_code returns', async () => {
    const { lateCalls } = await runToEnd(FAN_OUT_WITH_DENIAL);

    assert.deepEqual(lateCalls, []);
  });

  it('should record the failed run in the ledger', async () => {
    const { ext } = await runToEnd(FAN_OUT_WITH_DENIAL);

    assert.deepEqual(
      ext.ledger().map((entry) => entry.ok),
      [false],
    );
  });

  it('should report the calls cancelled before they were sent', async () => {
    const { out } = await runToEnd(FAN_OUT_WITH_DENIAL);

    assert.deepEqual(out.cancelled, { 'probe.write_item': 41 });
  });

  it('should report the calls still running when the run ended', async () => {
    const { out } = await runToEnd(FAN_OUT_WITH_DENIAL);

    assert.deepEqual(out.unfinished, { 'probe.write_item': 8 });
  });

  it('should run the next script normally', async () => {
    const { ext } = await runToEnd(FAN_OUT_WITH_DENIAL);

    const next = await ext.runCode('return 1;');

    assert.equal(next.result, 1);
  });
});

describe('run_code when the wall-clock limit ends a run with calls pending', { concurrency: true }, () => {
  const env = { CODEMODE_WALL_MS: '300' };

  it('should tear down cleanly when the wall clock interrupts a CPU-bound script', async () => {
    const { ext } = await runToEnd('for (;;) {}', { env });

    assert.doesNotMatch(ext.extensionLog(), /recycled/);
  });

  it('should fail with the wall-clock error', async () => {
    const { out } = await runToEnd(FAN_OUT, { env });

    assert.equal(out.error, 'Wall-clock limit of 0.3 s reached');
  });

  it('should start no inner call after run_code returns', async () => {
    const { lateCalls } = await runToEnd(FAN_OUT, { env });

    assert.deepEqual(lateCalls, []);
  });

  it('should record the failed run in the ledger', async () => {
    const { ext } = await runToEnd(FAN_OUT, { env });

    assert.deepEqual(
      ext.ledger().map((entry) => entry.ok),
      [false],
    );
  });
});

describe('run_code when its invocation signal aborts', { concurrency: true }, () => {
  const cancelMidRun = () => {
    const { signal, cancelRun } = cancelTool();
    return runToEnd(CANCEL_DURING_FAN_OUT, { signal, extraTools: [cancelRun] });
  };

  it('should stop the run with a cancellation error', async () => {
    const { out } = await cancelMidRun();

    assert.equal(out.error, 'Run cancelled: Copilot aborted the run_code call');
  });

  it('should start no inner call after run_code returns', async () => {
    const { lateCalls } = await cancelMidRun();

    assert.deepEqual(lateCalls, []);
  });

  it('should report the calls cancelled by the abort', async () => {
    const { out } = await cancelMidRun();

    assert.deepEqual(out.cancelled, { 'probe.write_item': 33 });
  });
});

describe('run_code when its invocation signal aborts before the script starts', { concurrency: true }, () => {
  // The tool list takes 300 ms to load, so the abort lands before the script can start.
  const cancelDuringLoad = () => runToEnd(FAN_OUT, { signal: AbortSignal.timeout(50), metadataDelayMs: 300 });

  it('should stop the run with a cancellation error', async () => {
    const { out } = await cancelDuringLoad();

    assert.equal(out.error, 'Run cancelled: Copilot aborted the run_code call');
  });

  it('should send no inner call', async () => {
    const { ext } = await cancelDuringLoad();

    assert.deepEqual(ext.calls, []);
  });
});

describe('run_code inner call timeout', () => {
  it('should say a timed-out call may still complete', async () => {
    const { out } = await runToEnd('try { await probe.slow_item({}); } catch (e) { return e.message; }', { env: { CODEMODE_CALL_TIMEOUT_MS: '50' } });

    assert.equal(out.result, 'probe.slow_item timed out after 50 ms. It may still complete: check its effect before retrying it.');
  });
});
