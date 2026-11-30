import variant from '@jitl/quickjs-singlefile-mjs-release-sync';
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from 'quickjs-emscripten-core';
import { namespacesOf } from './catalog.mjs';
import { createInvoker } from './invoke.mjs';
import { normalizeCode, toJs } from './normalize.mjs';
import { sleep } from './timing.mjs';

const MAX_COMPLETED_LISTED = 20;

const PRELUDE = `
const __mk = (ns) => new Proxy({}, { get: (_, fn) => (typeof fn !== 'string' || fn === 'then') ? undefined
  : async (input = {}) => JSON.parse(await __call(ns, fn, JSON.stringify(input ?? {}))) });
const __fmt = (a) => a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ');
globalThis.console = { log: (...a) => __log(__fmt(a)), info: (...a) => __log(__fmt(a)), warn: (...a) => __log(__fmt(a)), error: (...a) => __log(__fmt(a)) };
globalThis.callTool = async (name, input = {}) => JSON.parse(await __call('', String(name), JSON.stringify(input ?? {})));
`;

const namespaceSetup = (fns) => namespacesOf(fns).map((ns) => `globalThis[${JSON.stringify(ns)}] = __mk(${JSON.stringify(ns)});`).join('\n');

const wrapProgram = (js) => `(async () => { const __r = await ${js}(); return JSON.stringify({ v: __r === undefined ? null : __r, s: globalThis.state ?? {} }); })()`;

const describeError = (e) =>
  typeof e === 'object' && e ? `${e.name ?? 'Error'}: ${e.message}${e.stack ? `\n${String(e.stack).split('\n').slice(0, 4).join('\n')}` : ''}` : String(e);

// __call(ns, fn, argsJson) returns a QuickJS promise settled by the host-side invoke.
function bindCall(vm, runtime, invoke, isAlive) {
  const callFn = vm.newFunction('__call', (nsH, fnH, argsH) => {
    const ns = vm.getString(nsH);
    const fn = vm.getString(fnH);
    const args = JSON.parse(vm.getString(argsH));
    const deferred = vm.newPromise();
    invoke(ns, fn, args)
      .then((value) => {
        if (!isAlive()) return;
        const h = vm.newString(JSON.stringify(value === undefined ? null : value));
        deferred.resolve(h);
        h.dispose();
      })
      .catch((err) => {
        if (!isAlive()) return;
        const h = vm.newError(err.message);
        deferred.reject(h);
        h.dispose();
      });
    deferred.settled.then(() => isAlive() && runtime.executePendingJobs());
    return deferred.handle;
  });
  vm.setProp(vm.global, '__call', callFn);
  callFn.dispose();
}

// __log(line) keeps console output up to `limit` characters in total.
function bindLog(vm, logs, limit) {
  let chars = 0;
  const logFn = vm.newFunction('__log', (h) => {
    const line = vm.getString(h);
    if (chars < limit) logs.push(line.slice(0, limit - chars));
    chars += line.length;
  });
  vm.setProp(vm.global, '__log', logFn);
  logFn.dispose();
}

// The script's settled promise as { error } or { value, state }, with `state` as JSON text.
// Disposes the promise's result handle.
function takeOutcome(vm, res, limits) {
  if (res.timeout) return { error: `Wall-clock limit of ${limits.wallMs / 1000} s reached` };
  if (res.error) {
    const e = vm.dump(res.error);
    res.error.dispose();
    return { error: describeError(e) };
  }
  const out = JSON.parse(vm.getString(res.value));
  res.value.dispose();
  return { value: out.v, state: JSON.stringify(out.s ?? {}) };
}

async function runProgram(vm, runtime, { js, fns, carried, limits }) {
  vm.unwrapResult(vm.evalCode(PRELUDE)).dispose();
  vm.unwrapResult(vm.evalCode(`${namespaceSetup(fns)}\nglobalThis.state = ${carried.state};\nglobalThis.$last = ${carried.last};`)).dispose();
  const promiseHandle = vm.unwrapResult(vm.evalCode(wrapProgram(js), 'run_code.js'));
  const settled = vm.resolvePromise(promiseHandle);
  promiseHandle.dispose();
  runtime.executePendingJobs();
  return takeOutcome(vm, await Promise.race([settled, sleep(limits.wallMs).then(() => ({ timeout: true }))]), limits);
}

// `state` and `$last` as the next run sees them; a value over the carry limit is not kept.
function carryState(carried, outcome, limits) {
  if (outcome.state !== undefined && outcome.state.length <= limits.carryChars) carried.state = outcome.state;
}

function carryLast(carried, full, limits) {
  carried.last = full.length <= limits.carryChars ? full : 'null';
}

// Runs `js` in a fresh QuickJS runtime and context, disposed when the script settles.
async function evaluate(QuickJS, js, { fns, invoke, run, carried, limits }) {
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(limits.stackBytes);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(run.started + limits.wallMs));
  const vm = runtime.newContext();
  let alive = true;
  bindCall(vm, runtime, invoke, () => alive);
  bindLog(vm, run.logs, limits.logChars);
  try {
    const outcome = await runProgram(vm, runtime, { js, fns, carried, limits });
    // Before teardown, so `state` is kept even when disposing the runtime throws.
    carryState(carried, outcome, limits);
    return outcome;
  } catch (err) {
    return { error: err.message };
  } finally {
    alive = false;
    vm.dispose();
    runtime.dispose();
  }
}

const logsOf = (run) => (run.logs.length ? { logs: run.logs } : {});

// What run_code sends back after the script returned `value`, serialized as `full`.
function successText(value, full, run, limits) {
  let result = value;
  let truncated;
  if (full.length > limits.returnChars) {
    result = `${full.slice(0, limits.returnChars)}…`;
    truncated = { totalChars: full.length, hint: 'Return a narrower projection; the full value is in $last for the next run.' };
  }
  const failed = run.trace.filter((t) => !t.ok).map((t) => `${t.fn}: ${t.type ?? 'error'}`);
  return JSON.stringify({ result, ...logsOf(run), calls: run.trace.length, ...(failed.length ? { failed } : {}), ...(truncated ? { truncated } : {}) });
}

const failureText = (message, run) =>
  JSON.stringify({ error: message, ...logsOf(run), calls: run.trace.length, completed: run.trace.filter((t) => t.ok).map((t) => t.fn).slice(0, MAX_COMPLETED_LISTED) });

// Calls `fn` one at a time, in call order, whatever each call's outcome.
function serialize(fn) {
  let queue = Promise.resolve();
  return (args) => {
    const run = queue.then(() => fn(args));
    queue = run.catch(() => {});
    return run;
  };
}

// Runs scripts, each in a fresh QuickJS context. `state` and `$last` carry over between
// runs, so runs are serialized: parallel calls cannot race on them. `record` appends each
// run to the ledger.
export function createSandbox({ catalog, shapes, execute, record, limits, log }) {
  const quickjs = newQuickJSWASMModuleFromVariant(variant);
  const carried = { state: '{}', last: 'null' };

  function fail(message, run) {
    const text = failureText(message, run);
    record({ ok: false, started: run.started, trace: run.trace, returnedChars: text.length, error: message, returned: text });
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
    const { value, error } = await evaluate(await quickjs, js, { fns, invoke, run, carried, limits });
    if (error) return fail(error, run);
    const full = JSON.stringify(value);
    carryLast(carried, full, limits);
    const text = successText(value, full, run, limits);
    record({ ok: true, started: run.started, trace: run.trace, returnedChars: text.length, returned: text });
    return text;
  }

  return { runCode: serialize(runCode) };
}
