import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { denied, loadExtension, success, tool } from './harness.mjs';

const ITEMS = [
  { id: 1, owner: 'ana' },
  { id: 2, owner: 'ben' },
];
const listItems = tool({ server: 'probe', name: 'list_items', run: () => success(ITEMS) });
const deniedWrite = tool({ server: 'probe', name: 'write_item', run: () => denied('The user rejected this tool call') });

const loadProbe = () => loadExtension({ tools: [listItems, deniedWrite] });
const CATCH_DENIED_WRITE = 'try { await probe.write_item({ id: 1 }); } catch (e) { return e.message; }';

describe('run_code', () => {
  it('should run TypeScript and return the script result', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode('const items: any[] = await probe.list_items({});\nreturn items.map((i) => i.owner);');

    assert.deepEqual(out.result, ['ana', 'ben']);
  });

  it('should count the inner calls a run makes', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode('await probe.list_items({});\nawait probe.list_items({});\nreturn null;');

    assert.equal(out.calls, 2);
  });

  it('should send each inner call through the session with its arguments', async () => {
    const ext = await loadProbe();

    await ext.runCode('return await probe.list_items({ count: 2 });');

    assert.deepEqual(ext.calls, [{ name: 'probe-list_items', arguments: { count: 2 } }]);
  });

  it('should throw a denied inner call into the script as an error it can catch', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode(CATCH_DENIED_WRITE);

    assert.equal(out.result, 'probe.write_item denied: The user rejected this tool call');
  });

  it('should list a denied inner call under failed', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode(CATCH_DENIED_WRITE);

    assert.deepEqual(out.failed, ['probe.write_item: denied']);
  });

  it('should return a failure naming the syntax error for code that does not parse', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode('const = ;');

    assert.match(out.error, /^Syntax error: /);
  });

  it('should carry state into the next run', async () => {
    const ext = await loadProbe();
    await ext.runCode('state.n = 41; return 1;');

    const out = await ext.runCode('return state.n + 1;');

    assert.equal(out.result, 42);
  });

  it('should expose the previous result as $last', async () => {
    const ext = await loadProbe();
    await ext.runCode('return [1, 2, 3];');

    const out = await ext.runCode('return $last.length;');

    assert.equal(out.result, 3);
  });

  it('should truncate a result over the return limit and point to $last', async () => {
    const ext = await loadProbe();

    const out = await ext.runCode("return 'x'.repeat(30000);");

    assert.deepEqual(out.truncated, { totalChars: 30002, hint: 'Return a narrower projection; the full value is in $last for the next run.' });
  });

  it("should record call totals and each call's size in the ledger", async () => {
    const ext = await loadProbe();

    await ext.runCode('const items = await probe.list_items({});\nreturn items.map((i) => i.owner);');

    const [entry] = ext.ledger();
    assert.deepEqual(
      { calls: entry.calls, keptChars: entry.keptChars, returnedChars: entry.returnedChars, trace: entry.trace.map(({ fn, chars, ok }) => ({ fn, chars, ok })) },
      { calls: 1, keptChars: 47, returnedChars: 34, trace: [{ fn: 'probe.list_items', chars: 47, ok: true }] },
    );
  });
});
