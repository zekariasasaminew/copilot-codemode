// run_code: runs scripts, each in a fresh QuickJS context. `state` and `$last` carry over
// between runs, so runs are serialized: parallel calls cannot race on them. `record`
// appends each run to the ledger.
import variant from '@jitl/quickjs-singlefile-mjs-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import { createInvoker } from './invoke.mjs';
import { normalizeCode, toJs } from './normalize.mjs';
import { evaluate } from './quickjs-run.mjs';
import { failureText, successText } from './run-result.mjs';
import { serialize } from './serial.mjs';

const CANCELLED = 'Run cancelled: Copilot aborted the run_code call';
const HINT_IN_LAST = 'Return a narrower projection; the full value is in $last for the next run.';
const HINT_NARROWER = 'Return a narrower projection.';

const fitsCarry = (json, limits) => json.length <= limits.carryChars;
const overLimit = (json, limits) => `${json.length} characters is over the ${limits.carryChars} limit`;

// Calls `endAtDeadline` at the run's deadline and aborts `controller` when Copilot cancels
// the call (`cancel`). Returns a function that stops watching.
function watchRun(controller, { cancel, deadline, endAtDeadline }) {
  const timer = setTimeout(endAtDeadline, deadline - Date.now());
  const onCancel = () => controller.abort(new Error(CANCELLED));
  cancel?.addEventListener('abort', onCancel, { once: true });
  if (cancel?.aborted) onCancel();
  return () => {
    clearTimeout(timer);
    cancel?.removeEventListener('abort', onCancel);
  };
}

// Why a module must be replaced, or undefined when it can be reused. WebAssembly memory
// never shrinks, so a module whose memory grew past the script heap limit is replaced, as
// is one whose teardown failed.
function spentReason(module, teardownError, limits) {
  if (teardownError) return { teardownError: teardownError.message };
  const wasmBytes = module.getWasmMemory().buffer.byteLength;
  return wasmBytes > limits.memoryBytes ? { wasmBytes } : undefined;
}

export function createSandbox({ catalog, shapes, execute, record, limits, log }) {
  let quickjs = newQuickJSWASMModuleFromVariant(variant);
  const carried = { state: '{}', last: 'null' };

  // The old module is freed once nothing references it.
  function renewIfSpent(module, teardownError) {
    const reason = spentReason(module, teardownError, limits);
    if (!reason) return;
    quickjs = newQuickJSWASMModuleFromVariant(variant);
    log('quickjs module recycled', reason);
  }

  function fail(message, run) {
    const text = failureText(message, run);
    record({ ok: false, run, text, error: message });
    return { textResultForLlm: text, resultType: 'failure', error: message };
  }

  // Carries `state` and the result ($last) into the next run where they fit, and warns where not.
  function succeed({ json, state }, run) {
    const keepState = fitsCarry(state, limits);
    const keepLast = fitsCarry(json, limits);
    if (keepState) carried.state = state;
    carried.last = keepLast ? json : 'null';
    const warnings = [
      !keepState && `state not saved: ${overLimit(state, limits)}, so the next run keeps the previous state`,
      !keepLast && `$last not saved: ${overLimit(json, limits)}, so the next run sees $last as null`,
    ].filter(Boolean);
    const text = successText(json, run, { returnChars: limits.returnChars, truncationHint: keepLast ? HINT_IN_LAST : HINT_NARROWER, warnings });
    record({ ok: true, run, text });
    return text;
  }

  async function runScript(code, { run, controller, endAtDeadline }) {
    const fns = await catalog.load();
    let js;
    try {
      js = toJs(normalizeCode(code));
    } catch (err) {
      return fail(`Syntax error: ${err.message}`, run);
    }
    const module = await quickjs;
    // The wall clock or Copilot may have ended the run while the tools or QuickJS loaded.
    if (controller.signal.aborted) return fail(controller.signal.reason.message, run);
    const invoke = createInvoker({ fns, trace: run.trace, execute, shapes, limits, log, signal: controller.signal });
    const { outcome, teardownError } = await evaluate(module, { js, fns, invoke, run, carried, limits, controller, endAtDeadline });
    renewIfSpent(module, teardownError);
    switch (outcome.kind) {
      case 'failed':
        return fail(outcome.error, run);
      case 'returned':
        return succeed(outcome, run);
      case 'carried-unloadable':
        carried.state = '{}';
        carried.last = 'null';
        return fail(outcome.error, run);
      default:
        throw new Error(`Unknown run outcome: ${outcome.kind}`);
    }
  }

  // `invocation.signal` aborts when Copilot cancels the call.
  async function runCode({ code }, { signal: cancel } = {}) {
    const started = Date.now();
    const run = { started, deadline: started + limits.wallMs, trace: [], logs: [] };
    const controller = new AbortController();
    const endAtDeadline = () => controller.abort(new Error(`Wall-clock limit of ${limits.wallMs / 1000} s reached`));
    const stopWatching = watchRun(controller, { cancel, deadline: run.deadline, endAtDeadline });
    try {
      return await runScript(code, { run, controller, endAtDeadline });
    } finally {
      stopWatching();
    }
  }

  return { runCode: serialize(runCode) };
}
