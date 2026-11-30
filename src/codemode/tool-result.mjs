import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Copilot spills large tool output to a temp file and returns a notice instead. Read the
// file back, but only when it is one of Copilot's own spill files in the OS temp folder,
// so a hostile tool cannot fake the notice to make us read an arbitrary path.
const SPILL = /^Output too large to read at once \([^)]*\)\. Saved to: (.+?)\r?\n/;
const SPILL_NAME = /^\d+-copilot-tool-output-[0-9a-f]+\.txt$/;

function unspill(text, log) {
  const m = typeof text === 'string' ? text.match(SPILL) : null;
  if (!m) return { text, spilled: false };
  const file = path.resolve(m[1].trim());
  if (path.dirname(file).toLowerCase() !== path.resolve(os.tmpdir()).toLowerCase() || !SPILL_NAME.test(path.basename(file))) {
    log('spill path rejected', file);
    return { text, spilled: false };
  }
  try {
    return { text: readFileSync(file, 'utf8'), spilled: true };
  } catch (err) {
    log('spill read failed', err.message);
    return { text, spilled: false };
  }
}

// One tool result as { ok, type, error, text, spilled }, whichever form Copilot returned it in.
export function normalizeResult(res, log) {
  if (typeof res === 'string') return { ok: true, ...unspill(res, log) };
  const raw = res?.textResultForLlm ?? (res?.contents ?? []).map((c) => c.text ?? '').join('\n');
  return { ok: res?.resultType === 'success', type: res?.resultType, error: res?.error, ...unspill(raw, log) };
}
