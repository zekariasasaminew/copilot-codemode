import * as nodeModule from 'node:module';

export function normalizeCode(raw) {
  let code = String(raw ?? '').trim();
  const fence = code.match(/^```[a-zA-Z]*\n([\s\S]*?)\n?```$/);
  if (fence) code = fence[1].trim();
  // Some models emit literal "\n" sequences instead of newlines.
  if (!code.includes('\n') && code.length > 80 && code.includes('\\n')) code = code.replace(/\\n/g, '\n');
  if (/^async\s*(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(code) || /^async\s+function\b/.test(code)) code = `return await (${code})();`;
  return code;
}

export function toJs(body) {
  const wrapped = `(async () => {\n${body}\n})`;
  return typeof nodeModule.stripTypeScriptTypes === 'function' ? nodeModule.stripTypeScriptTypes(wrapped) : wrapped;
}
