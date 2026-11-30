// One script run in a fresh QuickJS runtime and context: host functions, the program
// wrapper, the race against the run's abort signal, and teardown.
import { namespacesOf } from './catalog.mjs';

// __stringify is captured before the script runs, so a script that replaces
// JSON.stringify cannot make run_code send the model text that is not JSON.
const PRELUDE = `
const __stringify = JSON.stringify.bind(JSON);
const __mk = (ns) => new Proxy({}, { get: (_, fn) => (typeof fn !== 'string' || fn === 'then') ? undefined
  : async (input = {}) => JSON.parse(await __call(ns, fn, JSON.stringify(input ?? {}))) });
const __fmt = (a) => a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ');
globalThis.console = { log: (...a) => __log(__fmt(a)), info: (...a) => __log(__fmt(a)), warn: (...a) => __log(__fmt(a)), error: (...a) => __log(__fmt(a)) };
globalThis.callTool = async (name, input = {}) => JSON.parse(await __call('', String(name), JSON.stringify(input ?? {})));
`;

const namespaceSetup = (fns) => namespacesOf(fns).map((ns) => `globalThis[${JSON.stringify(ns)}] = __mk(${JSON.stringify(ns)});`).join('\n');

// Serializes the result and `state` once, inside QuickJS, and hands the host two JSON
// strings. `js` stays on the first line so stack traces keep the script's line numbers.
const wrapProgram = (js) => `(async () => { const __r = await ${js}();
  const __json = (what, v) => { try { return __stringify(v); } catch (e) { throw new TypeError('run_code could not serialize ' + what + ': ' + e.message); } };
  const __v = __r === undefined ? null : __r;
  const __j = __json('the return value', __v);
  if (__j === undefined) throw new TypeError('run_code can only return JSON values, not a ' + typeof __v);
  return { v: __j, s: __json('state', globalThis.state ?? {}) };
})()`;

const describeError = (e) =>
  typeof e === 'object' && e ? `${e.name ?? 'Error'}: ${e.message}${e.stack ? `\n${String(e.stack).split('\n').slice(0, 4).join('\n')}` : ''}` : String(e) || 'The script threw an empty value';

// __call(ns, fn, argsJson) returns a QuickJS promise settled by the host-side invoke. Each
// promise stays in `deferreds` until it settles, so teardown can free the unsettled ones.
function bindCall(vm, runtime, invoke, { isAlive, deferreds }) {
  const callFn = vm.newFunction('__call', (nsH, fnH, argsH) => {
    const ns = vm.getString(nsH);
    const fn = vm.getString(fnH);
    const args = JSON.parse(vm.getString(argsH));
    const deferred = vm.newPromise();
    deferreds.add(deferred);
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
    deferred.settled.then(() => {
      deferreds.delete(deferred);
      if (isAlive()) runtime.executePendingJobs();
    });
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

const abortedBy = (signal) =>
  new Promise((resolve) => (signal.aborted ? resolve({ aborted: true }) : signal.addEventListener('abort', () => resolve({ aborted: true }), { once: true })));

// The settled script as { kind: 'failed', error } or { kind: 'returned', json, state }, with
// the result and `state` as JSON text. Disposes the promise's result handle.
function takeOutcome(vm, res, signal) {
  if (res.aborted) return { kind: 'failed', error: signal.reason.message };
  if (res.error) {
    const e = vm.dump(res.error);
    res.error.dispose();
    return { kind: 'failed', error: describeError(e) };
  }
  const read = (key) => vm.getProp(res.value, key).consume((h) => vm.getString(h));
  const outcome = { kind: 'returned', json: read('v'), state: read('s') };
  res.value.dispose();
  return outcome;
}

async function runProgram(vm, runtime, { js, fns, carried, signal }) {
  vm.unwrapResult(vm.evalCode(PRELUDE)).dispose();
  // JSON.parse, not a source literal: QuickJS's parser overflows the host stack on values
  // nested a few hundred levels deep, which JSON.parse and JSON.stringify handle.
  vm.unwrapResult(vm.evalCode(`${namespaceSetup(fns)}\nglobalThis.state = JSON.parse(${JSON.stringify(carried.state)});\nglobalThis.$last = JSON.parse(${JSON.stringify(carried.last)});`)).dispose();
  const promiseHandle = vm.unwrapResult(vm.evalCode(wrapProgram(js), 'run_code.js'));
  const settled = vm.resolvePromise(promiseHandle);
  promiseHandle.dispose();
  runtime.executePendingJobs();
  return takeOutcome(vm, await Promise.race([settled, abortedBy(signal)]), signal);
}

// Frees every unsettled call promise, then the context and runtime. A promise left alive
// would fail QuickJS's leak check in runtime.dispose(). Returns the error if teardown failed.
function teardown(vm, runtime, deferreds) {
  try {
    deferreds.forEach((d) => d.dispose());
    vm.dispose();
    runtime.dispose();
    return undefined;
  } catch (err) {
    return err;
  }
}

// Runs `js` with `carried` state and $last as globals until the script settles or
// `controller` aborts (wall clock, cancellation). Aborts `controller` itself once the script
// settles, so calls still queued are cancelled before the runtime is freed.
export async function evaluate(QuickJS, { js, fns, invoke, run, carried, limits, controller }) {
  const { signal } = controller;
  const deadline = run.started + limits.wallMs;
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(limits.stackBytes);
  // A CPU-bound script blocks the event loop, so timers cannot abort it: check the deadline here too.
  runtime.setInterruptHandler(() => signal.aborted || Date.now() > deadline);
  const vm = runtime.newContext();
  let alive = true;
  const deferreds = new Set();
  bindCall(vm, runtime, invoke, { isAlive: () => alive, deferreds });
  bindLog(vm, run.logs, limits.logChars);
  let outcome;
  try {
    outcome = await runProgram(vm, runtime, { js, fns, carried, signal });
  } catch (err) {
    outcome = { kind: 'failed', error: err.message };
  }
  controller.abort(new Error('The run ended before this call was sent'));
  alive = false;
  return { outcome, teardownError: teardown(vm, runtime, deferreds) };
}
