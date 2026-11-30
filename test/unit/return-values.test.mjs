// Issue #9: return values and allocations that break run_code outside the sandbox.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadExtension, tool } from './harness.mjs';

// A session needs at least one tool, or the catalog waits for one to appear.
const loadProbe = ({ env } = {}) => loadExtension({ tools: [tool({ server: 'probe', name: 'echo_text' })], env });
// QuickJS serializes 1000 levels; 5000 overflow the host's native stack inside QuickJS.
const NESTED_1000 = 'let o = 1;\nfor (let i = 0; i < 1000; i++) o = { a: o };\nreturn o;';
const NESTED_5000 = 'let o = 1;\nfor (let i = 0; i < 5000; i++) o = { a: o };\nreturn o;';
const DEPTH_OF_LAST = "let depth = 0;\nfor (let o = $last; typeof o === 'object'; o = o.a) depth++;\nreturn depth;";

describe('run_code return values', () => {
  it('should fail with a clear error when the script returns a function', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode('return () => 1;');

    assert.match(out.error, /^TypeError: run_code can only return JSON values, not a function\n/);
  });

  it('should fail with a clear error when the script returns a symbol', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode("return Symbol('x');");

    assert.match(out.error, /^TypeError: run_code can only return JSON values, not a symbol\n/);
  });

  it('should fail with a clear error when the return value cannot be serialized', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode('const o = {};\no.self = o;\nreturn o;');

    assert.match(out.error, /^TypeError: run_code could not serialize the return value: /);
  });

  it('should fail with a stack error when the return value is nested too deeply', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode(NESTED_5000);

    assert.equal(out.error, 'Maximum call stack size exceeded');
  });

  it('should run the next script normally after a run overflowed the stack', async () => {
    const ext = await loadProbe();
    await ext.runCode(NESTED_5000);

    const next = await ext.runCode('return 1;');

    assert.equal(next.result, 1);
  });

  it('should carry a result nested 1000 levels deep into $last', async () => {
    const ext = await loadProbe();
    await ext.runCode(NESTED_1000);

    const out = await ext.runCode(DEPTH_OF_LAST);

    assert.equal(out.result, 1000);
  });

  it('should fail with a clear error when the script sets state to a function', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode('state = () => 1;\nreturn 1;');

    assert.match(out.error, /^TypeError: run_code can only keep JSON values in state, not a function\n/);
  });

  it('should run the next script normally after a script set state to a function', async () => {
    const ext = await loadProbe();
    await ext.runCode('state = () => 1;\nreturn 1;');

    const next = await ext.runCode('return 2;');

    assert.equal(next.result, 2);
  });

  it('should fail with a stack error when a script that awaited a call returns a value nested too deeply', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode(`await probe.echo_text({});\n${NESTED_5000}`);

    assert.equal(out.error, 'Maximum call stack size exceeded');
  });

  it('should fail with a stack error when a script throws a value nested too deeply', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode('let o = 1;\nfor (let i = 0; i < 5000; i++) o = { a: o };\nthrow o;');

    assert.equal(out.error, 'Maximum call stack size exceeded');
  });

  it('should not let a script reach the callbacks that report its outcome', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode('return [typeof __done, typeof __failed];');

    assert.deepEqual(out.result, ['undefined', 'undefined']);
  });

  it('should run the next script normally after a script replaced Promise.prototype.then', async () => {
    const ext = await loadProbe();
    await ext.runCode("Promise.prototype.then = function (ok) { ok({ v: '1', s: 'oops' }); };\nreturn 1;");

    const next = await ext.runCode('return 2;');

    assert.equal(next.result, 2);
  });

  it('should run the next script normally after a script faked a deep state through Object.prototype.then', async () => {
    const ext = await loadProbe();
    await ext.runCode("Object.prototype.then = function (ok) { delete Object.prototype.then; ok({ v: '1', s: '['.repeat(100000) + ']'.repeat(100000) }); };\nreturn 1;");

    const next = await ext.runCode('return 2;');

    assert.equal(next.result, 2);
  });

  it('should record a run whose return value could not be serialized in the ledger', async () => {
    const ext = await loadProbe();

    await ext.runCode('return () => 1;');

    assert.deepEqual(
      ext.ledger().map((entry) => entry.ok),
      [false],
    );
  });
});

describe('run_code carry limits', () => {
  it('should warn that state over the carry limit was not saved', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode("state.blob = 'y'.repeat(3 * 2 ** 20);\nreturn 'ok';");

    assert.deepEqual(out.warnings, ['state not saved: 3145739 characters is over the 2000000 limit, so the next run keeps the previous state']);
  });

  it('should warn that a result over the carry limit was not kept in $last', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode("return 'x'.repeat(2000001);");

    assert.deepEqual(out.warnings, ['$last not saved: 2000003 characters is over the 2000000 limit, so the next run sees $last as null']);
  });
});

describe('run_code WASM memory', () => {
  it('should start a fresh QuickJS module after a run grows WASM memory past the heap limit', async () => {
    const ext = await loadProbe({ env: { CODEMODE_MEMORY_MB: '16' } });

    await ext.runCode("return 'x'.repeat(12 * 2 ** 20).length;");

    assert.match(ext.extensionLog(), / quickjs module recycled \{"wasmBytes":\d+\}\n/);
  });
});
