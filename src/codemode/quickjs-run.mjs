// One script run in a fresh QuickJS runtime and context: host functions, the program
// wrapper, the race against the run's abort signal, and teardown.
import { namespacesOf } from './catalog.mjs';

// __stringify, __then and __apply are captured before the script runs, so a script that
// replaces JSON.stringify, Promise.prototype.then or Reflect.apply cannot change how
// run_code serializes or reports its outcome.
const PRELUDE = `
const __stringify = JSON.stringify.bind(JSON);
const __then = Promise.prototype.then;
const __apply = Reflect.apply;
const __mk = (ns) => new Proxy({}, { get: (_, fn) => (typeof fn !== 'string' || fn === 'then') ? undefined
  : async (input = {}) => JSON.parse(await __call(ns, fn, JSON.stringify(input ?? {}))) });
const __fmt = (a) => a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ');
globalThis.console = { log: (...a) => __log(__fmt(a)), info: (...a) => __log(__fmt(a)), warn: (...a) => __log(__fmt(a)), error: (...a) => __log(__fmt(a)) };
globalThis.callTool = async (name, input = {}) => JSON.parse(await __call('', String(name), JSON.stringify(input ?? {})));
`;

const namespaceSetup = (fns) => namespacesOf(fns).map((ns) => `globalThis[${JSON.stringify(ns)}] = __mk(${JSON.stringify(ns)});`).join('\n');

// Serializes the result and `state` once, inside QuickJS, into two JSON strings; a value
// JSON cannot represent fails the run. The returned object has no prototype, so a script
// that defines Object.prototype.then cannot intercept it. `js` stays on the first line so
// stack traces keep the script's line numbers.
const wrapProgram = (js) => `(async () => { const __r = await ${js}();
  const __json = (v, name, rule) => {
    let j;
    try { j = __stringify(v); } catch (e) { throw new TypeError('run_code could not serialize ' + name + ': ' + e.message); }
    if (j === undefined) throw new TypeError('run_code can only ' + rule + ', not a ' + typeof v);
    return j;
  };
  return { __proto__: null, v: __json(__r === undefined ? null : __r, 'the return value', 'return JSON values'), s: __json(globalThis.state ?? {}, 'state', 'keep JSON values in state') };
})()`;

const describeError = (e) =>
  typeof e === 'object' && e ? `${e.name ?? 'Error'}: ${e.message}${e.stack ? `\n${String(e.stack).split('\n').slice(0, 4).join('\n')}` : ''}` : String(e) || 'The script threw an empty value';

// Runs QuickJS's pending jobs. An error that escapes QuickJS (a job's uncaught exception,
// or a host error such as a V8 stack overflow inside QuickJS) ends the run through `fail`.
function runJobs(vm, runtime, fail) {
  try {
    const res = runtime.executePendingJobs();
    if (res.error) fail(new Error(dumpedError(vm, res.error)));
    res.dispose();
  } catch (err) {
    fail(err);
  }
}

// __call(ns, fn, argsJson) returns a QuickJS promise settled by the host-side invoke. Each
// promise stays in `deferreds` until it settles, so teardown can free the unsettled ones.
function bindCall(vm, runtime, invoke, { isAlive, deferreds, fail }) {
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
      if (isAlive()) runJobs(vm, runtime, fail);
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

const aborted = (signal) => new Promise((resolve) => (signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve(), { once: true })));

const failed = (error) => ({ kind: 'failed', error });

// Attaches the host callbacks to the program's promise. Evaluated apart from the script, so
// the script cannot reach the callbacks.
const REPORTER = '(p, done, failed) => __apply(__then, p, [(r) => done(r.v, r.s), failed])';

const isJson = (text) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

// Carried text that is not JSON would break every later run, so check what came back.
const returnedOutcome = (json, state) => (isJson(json) && isJson(state) ? { kind: 'returned', json, state } : failed('run_code got a result or state that is not JSON'));

// vm.dump can overflow the host stack on a deeply nested thrown value.
function dumpedError(vm, e) {
  try {
    return describeError(vm.dump(e));
  } catch (err) {
    return err.message;
  }
}

// Starts the script. Its outcome comes back through two host callbacks that read their
// values at once, so no QuickJS handle outlives the run. Resolves to failed or
// { kind: 'returned', json, state }.
function startProgram(vm, js) {
  return new Promise((resolve) => {
    const reporter = vm.unwrapResult(vm.evalCode(REPORTER));
    const done = vm.newFunction('done', (v, s) => resolve(returnedOutcome(vm.getString(v), vm.getString(s))));
    const fail = vm.newFunction('failed', (e) => resolve(failed(dumpedError(vm, e))));
    const handles = [reporter, done, fail];
    try {
      const program = vm.unwrapResult(vm.evalCode(wrapProgram(js), 'run_code.js'));
      handles.push(program);
      vm.unwrapResult(vm.callFunction(reporter, vm.undefined, program, done, fail)).dispose();
    } finally {
      handles.forEach((h) => h.dispose());
    }
  });
}

class CarriedUnloadable extends Error {}

// Loads `state` and `$last` from the previous run. JSON.parse, not a source literal: QuickJS's
// parser overflows the host stack on values nested a few hundred levels deep.
function loadCarried(vm, carried) {
  try {
    vm.unwrapResult(vm.evalCode(`globalThis.state = JSON.parse(${JSON.stringify(carried.state)});\nglobalThis.$last = JSON.parse(${JSON.stringify(carried.last)});`)).dispose();
  } catch (err) {
    throw new CarriedUnloadable(`run_code could not load state and $last from the previous run (${err.message}), so both are reset`);
  }
}

async function runProgram(vm, runtime, { js, fns, carried, signal, fail }) {
  vm.unwrapResult(vm.evalCode(PRELUDE)).dispose();
  vm.unwrapResult(vm.evalCode(namespaceSetup(fns))).dispose();
  loadCarried(vm, carried);
  const settled = startProgram(vm, js);
  runJobs(vm, runtime, fail);
  const outcome = await Promise.race([settled, aborted(signal)]);
  // An aborted run fails with the abort's reason, even if the script settled as it was interrupted.
  return signal.aborted ? failed(signal.reason.message) : outcome;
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
// `controller` aborts (wall clock, cancellation, an error that escaped QuickJS). Aborts
// `controller` itself once the script settles, so calls still queued are cancelled before
// the runtime is freed. The outcome is failed, returned, or carried-unloadable when the
// previous run's state and $last could not be loaded.
export async function evaluate(QuickJS, { js, fns, invoke, run, carried, limits, controller, endAtDeadline }) {
  const { signal } = controller;
  const fail = (err) => controller.abort(err);
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(limits.stackBytes);
  // A CPU-bound script blocks the event loop, so the wall-clock timer cannot end it: the
  // interrupt handler checks the deadline too.
  runtime.setInterruptHandler(() => {
    if (Date.now() > run.deadline) endAtDeadline();
    return signal.aborted;
  });
  const vm = runtime.newContext();
  let alive = true;
  const deferreds = new Set();
  bindCall(vm, runtime, invoke, { isAlive: () => alive, deferreds, fail });
  bindLog(vm, run.logs, limits.logChars);
  let outcome;
  try {
    outcome = await runProgram(vm, runtime, { js, fns, carried, signal, fail });
  } catch (err) {
    outcome = err instanceof CarriedUnloadable ? { kind: 'carried-unloadable', error: err.message } : failed(err.message);
  }
  controller.abort(new Error('The run ended before this call was sent'));
  alive = false;
  return { outcome, teardownError: teardown(vm, runtime, deferreds) };
}
