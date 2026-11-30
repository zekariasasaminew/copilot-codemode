// run_code: runs scripts, each in a fresh QuickJS context. `state` and `$last` carry over
// between runs, so runs are serialized: parallel calls cannot race on them. `record`
// appends each run to the ledger.
import variant from '@jitl/quickjs-singlefile-mjs-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import { createInvoker } from './invoke.mjs';
import { normalizeCode, toJs } from './normalize.mjs';
import { evaluate } from './quickjs-run.mjs';
import { failureText, successText } from './run-result.mjs';

// Writes the script's final `state` into `carried`, unless it is over the carry limit.
function carryState(carried, state, limits) {
  if (state.length <= limits.carryChars) carried.state = state;
}

// Writes the script's result into `carried` as $last, or null when over the carry limit.
function carryLast(carried, full, limits) {
  carried.last = full.length <= limits.carryChars ? full : 'null';
}

// Calls `fn` one at a time, in call order, whatever each call's outcome.
function serialize(fn) {
  let queue = Promise.resolve();
  return (args) => {
    const next = queue.then(() => fn(args));
    queue = next.catch(() => {});
    return next;
  };
}

export function createSandbox({ catalog, shapes, execute, record, limits, log }) {
  const quickjs = newQuickJSWASMModuleFromVariant(variant);
  const carried = { state: '{}', last: 'null' };

  function fail(message, run) {
    const text = failureText(message, run);
    record({ ok: false, run, text, error: message });
    return { textResultForLlm: text, resultType: 'failure', error: message };
  }

  async function runCode({ code }) {
    const run = { started: Date.now(), trace: [], logs: [] };
    const fns = await catalog.load();
    const invoke = createInvoker({ fns, trace: run.trace, execute, shapes, limits, log });
    let js;
    try {
      js = toJs(normalizeCode(code));
    } catch (err) {
      return fail(`Syntax error: ${err.message}`, run);
    }
    const keepState = (state) => carryState(carried, state, limits);
    const { value, error } = await evaluate(await quickjs, { js, fns, invoke, run, carried, limits, keepState });
    if (error) return fail(error, run);
    const full = JSON.stringify(value);
    carryLast(carried, full, limits);
    const text = successText(value, full, run, limits);
    record({ ok: true, run, text });
    return text;
  }

  return { runCode: serialize(runCode) };
}
