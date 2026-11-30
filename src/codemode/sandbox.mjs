// run_code: runs scripts, each in a fresh QuickJS context. `state` and `$last` carry over
// between runs, so runs are serialized: parallel calls cannot race on them. `record`
// appends each run to the ledger.
import variant from '@jitl/quickjs-singlefile-mjs-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import { createInvoker } from './invoke.mjs';
import { normalizeCode, toJs } from './normalize.mjs';
import { evaluate } from './quickjs-run.mjs';
import { failureText, successText } from './run-result.mjs';

const CANCELLED = 'Run cancelled: Copilot aborted the run_code call';
const HINT_IN_LAST = 'Return a narrower projection; the full value is in $last for the next run.';
const HINT_NARROWER = 'Return a narrower projection.';

const fitsCarry = (json, limits) => json.length <= limits.carryChars;
const overLimit = (json, limits) => `${json.length} characters is over the ${limits.carryChars} limit`;

// One warning for each value too large to carry into the next run.
const carryWarnings = ({ json, state }, limits) =>
  [
    !fitsCarry(state, limits) && `state not saved: ${overLimit(state, limits)}, so the next run keeps the previous state`,
    !fitsCarry(json, limits) && `$last not saved: ${overLimit(json, limits)}, so the next run sees $last as null`,
  ].filter(Boolean);

// Writes the script's final `state` and its result ($last) into `carried`, each only if it fits.
function carry(carried, { json, state }, limits) {
  if (fitsCarry(state, limits)) carried.state = state;
  carried.last = fitsCarry(json, limits) ? json : 'null';
}

// Aborts `controller` when the wall clock runs out or Copilot cancels the call (`cancel`).
// Returns a function that stops watching.
function watchRun(controller, { cancel, deadline, wallMs }) {
  const timer = setTimeout(() => controller.abort(new Error(`Wall-clock limit of ${wallMs / 1000} s reached`)), deadline - Date.now());
  const onCancel = () => controller.abort(new Error(CANCELLED));
  cancel?.addEventListener('abort', onCancel, { once: true });
  return () => {
    clearTimeout(timer);
    cancel?.removeEventListener('abort', onCancel);
  };
}

// Calls `fn` one at a time, in call order, whatever each call's outcome.
function serialize(fn) {
  let queue = Promise.resolve();
  return (...args) => {
    const next = queue.then(() => fn(...args));
    queue = next.catch(() => {});
    return next;
  };
}

export function createSandbox({ catalog, shapes, execute, record, limits, log }) {
  let quickjs = newQuickJSWASMModuleFromVariant(variant);
  const carried = { state: '{}', last: 'null' };

  // WebAssembly memory never shrinks, so a module whose memory grew past the script heap
  // limit (or whose teardown failed) is replaced; the old one is freed once unreferenced.
  function renewIfSpent(module, teardownError) {
    if (teardownError) {
      quickjs = newQuickJSWASMModuleFromVariant(variant);
      log('quickjs module recycled', { teardownError: teardownError.message });
      return;
    }
    const wasmBytes = module.getWasmMemory().buffer.byteLength;
    if (wasmBytes <= limits.memoryBytes) return;
    quickjs = newQuickJSWASMModuleFromVariant(variant);
    log('quickjs module recycled', { wasmBytes });
  }

  function fail(message, run) {
    const text = failureText(message, run);
    record({ ok: false, run, text, error: message });
    return { textResultForLlm: text, resultType: 'failure', error: message };
  }

  function succeed(returned, run) {
    carry(carried, returned, limits);
    const truncationHint = fitsCarry(returned.json, limits) ? HINT_IN_LAST : HINT_NARROWER;
    const text = successText(returned.json, run, { returnChars: limits.returnChars, truncationHint, warnings: carryWarnings(returned, limits) });
    record({ ok: true, run, text });
    return text;
  }

  // `invocation.signal` aborts when Copilot cancels the call.
  async function runCode({ code }, { signal: cancel } = {}) {
    const run = { started: Date.now(), trace: [], logs: [] };
    if (cancel?.aborted) return fail(CANCELLED, run);
    const fns = await catalog.load();
    const controller = new AbortController();
    const invoke = createInvoker({ fns, trace: run.trace, execute, shapes, limits, log, signal: controller.signal });
    let js;
    try {
      js = toJs(normalizeCode(code));
    } catch (err) {
      return fail(`Syntax error: ${err.message}`, run);
    }
    const module = await quickjs;
    const stopWatching = watchRun(controller, { cancel, deadline: run.started + limits.wallMs, wallMs: limits.wallMs });
    let ended;
    try {
      ended = await evaluate(module, { js, fns, invoke, run, carried, limits, controller });
    } finally {
      stopWatching();
    }
    renewIfSpent(module, ended.teardownError);
    switch (ended.outcome.kind) {
      case 'failed':
        return fail(ended.outcome.error, run);
      case 'returned':
        return succeed(ended.outcome, run);
      default:
        throw new Error(`Unknown run outcome: ${ended.outcome.kind}`);
    }
  }

  return { runCode: serialize(runCode) };
}
