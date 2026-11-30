// Issue #4: a one-line script is rewritten for escaped line breaks only when it does not
// compile as sent, so `\n` inside strings, regexes and paths keeps its meaning.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadExtension, tool } from './harness.mjs';

const run = async (code) => (await loadExtension({ tools: [tool({ server: 'probe', name: 'list_items' })] })).runCode(code);

describe('one-line scripts that compile as sent', () => {
  it('should keep a line break escape inside a string', async () => {
    const out = await run(String.raw`const rows = ['alpha', 'beta']; return rows.join('\n') + ' (joined with a line break between them)';`);

    assert.equal(out.result, 'alpha\nbeta (joined with a line break between them)');
  });

  it('should keep a line break escape inside a regular expression', async () => {
    const out = await run(String.raw`const s = 'a\nb\nc'; return s.split(/\n/).length + ' pieces after splitting the text on line breaks';`);

    assert.equal(out.result, '3 pieces after splitting the text on line breaks');
  });

  it('should keep an escaped backslash followed by n', async () => {
    const out = await run(String.raw`const path = 'C:\\new\\notes.txt'; return path + ' is the file the script would pass to a tool';`);

    assert.equal(out.result, String.raw`C:\new\notes.txt is the file the script would pass to a tool`);
  });

  it('should keep a line break escape inside a string in a script that ends in a comment', async () => {
    const out = await run(String.raw`return ['alpha', 'beta'].join('\n'); // joined with a line break`);

    assert.equal(out.result, 'alpha\nbeta');
  });
});

describe('one-line scripts sent with escaped line breaks', () => {
  it('should run a long script with real line breaks in place of the escapes', async () => {
    const out = await run(String.raw`const a = 1;\nconst b = 2;\nreturn { sum: a + b, note: 'two constants added in a one-line script' };`);

    assert.deepEqual(out.result, { sum: 3, note: 'two constants added in a one-line script' });
  });

  it('should run a short script with real line breaks in place of the escapes', async () => {
    const out = await run(String.raw`const a = 1;\nreturn a + 1;`);

    assert.equal(out.result, 2);
  });

  it('should run a script whose escaped line breaks follow a comment', async () => {
    const out = await run(String.raw`const a = 1; // the first value\nreturn a + 1;`);

    assert.equal(out.result, 2);
  });

  it('should keep an escaped backslash followed by n while replacing the escapes', async () => {
    const out = await run(String.raw`const path = 'C:\\new';\nreturn path;`);

    assert.equal(out.result, String.raw`C:\new`);
  });
});
