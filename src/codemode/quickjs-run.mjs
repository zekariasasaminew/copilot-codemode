// One script run in a fresh QuickJS runtime and context: host functions, the program
// wrapper, the wall-clock race, and teardown.
import { shouldInterruptAfterDeadline } from 'quickjs-emscripten-core';
import { namespacesOf } from './catalog.mjs';
import { sleep } from './timing.mjs';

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

// The settled script as { kind: 'failed', error } or { kind: 'returned', value, state },
// with `state` as JSON text. Disposes the promise's result handle.
function takeOutcome(vm, res, limits) {
  if (res.timeout) return { kind: 'failed', error: `Wall-clock limit of ${limits.wallMs / 1000} s reached` };
  if (res.error) {
    const e = vm.dump(res.error);
    res.error.dispose();
    return { kind: 'failed', error: describeError(e) };
  }
  const out = JSON.parse(vm.getString(res.value));
  res.value.dispose();
  return { kind: 'returned', value: out.v, state: JSON.stringify(out.s ?? {}) };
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

// Runs `js` with `carried` state and $last as globals. `keepState(state)` runs before
// teardown when the script returned, so state is kept even if disposing the runtime throws.
export async function evaluate(QuickJS, { js, fns, invoke, run, carried, limits, keepState }) {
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
    if (outcome.kind === 'returned') keepState(outcome.state);
    return outcome;
  } catch (err) {
    return { kind: 'failed', error: err.message };
  } finally {
    alive = false;
    vm.dispose();
    runtime.dispose();
  }
}
