import * as nodeModule from 'node:module';
import vm from 'node:vm';

export function normalizeCode(raw) {
  let code = String(raw ?? '').trim();
  const fence = code.match(/^```[a-zA-Z]*\n([\s\S]*?)\n?```$/);
  if (fence) code = fence[1].trim();
  code = withLineBreaks(code);
  if (/^async\s*(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(code) || /^async\s+function\b/.test(code)) code = `return await (${code})();`;
  return code;
}

export function toJs(body) {
  const wrapped = `(async () => {\n${body}\n})`;
  return typeof nodeModule.stripTypeScriptTypes === 'function' ? nodeModule.stripTypeScriptTypes(wrapped) : wrapped;
}

// Some models send a script on one line with "\n" escapes in place of line breaks. The
// escapes become line breaks only when the script does not compile as sent and does after,
// so a "\n" inside a string, regex or path keeps its meaning.
function withLineBreaks(code) {
  if (code.includes('\n') || !code.includes('\\n') || compiles(code)) return code;
  const rewritten = code.replace(/\\n/g, '\n');
  return compiles(rewritten) ? rewritten : code;
}

// Compiles the script without running it.
function compiles(body) {
  try {
    new vm.Script(toJs(body));
    return true;
  } catch {
    return false;
  }
}
