import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CALL_STATUS } from './call-status.mjs';

// Copilot spills large tool output to a temp file and returns a notice instead. Read the
// file back, but only when it is one of Copilot's own spill files in the OS temp folder,
// so a hostile tool cannot fake the notice to make us read an arbitrary path. MCP output is
// saved as <ms>-copilot-tool-output-<hex>.txt, shell output as
// <ms>-copilot-tool-output-<pid>-<uuid>.txt.
const SPILL = /^Output too large to read at once \([^)]*\)\. Saved to: (.+?)\r?\n/;
const SPILL_NAME = /^\d+-copilot-tool-output-(?:\d+-)?[0-9a-f-]+\.txt$/;

const isSpillFile = (file) => path.dirname(file).toLowerCase() === path.resolve(os.tmpdir()).toLowerCase() && SPILL_NAME.test(path.basename(file));

// { text, spilled: true } when the output was read back, { text, spilled: false } when there
// was no notice, and { spilled: 'rejected', error } when the notice was not followed, so the
// call fails instead of handing the notice to the script as if it were the output.
function unspill(text, log) {
  const m = typeof text === 'string' ? text.match(SPILL) : null;
  if (!m) return { text, spilled: false };
  const file = path.resolve(m[1].trim());
  const saved = `the result is a notice that output was saved to ${file}`;
  if (!isSpillFile(file)) {
    log('spill path rejected', file);
    return { text, spilled: 'rejected', error: `${saved}, and run_code reads saved output only from Copilot's spill files in ${os.tmpdir()}` };
  }
  try {
    return { text: readFileSync(file, 'utf8'), spilled: true };
  } catch (err) {
    log('spill read failed', err.message);
    return { text, spilled: 'rejected', error: `${saved}, which run_code could not read: ${err.message}` };
  }
}

// One tool result as { ok, type, error, text, spilled }, whichever form Copilot returned it in.
export function normalizeResult(res, log) {
  const ok = typeof res === 'string' || res?.resultType === 'success';
  const raw = typeof res === 'string' ? res : (res?.textResultForLlm ?? (res?.contents ?? []).map((c) => c.text ?? '').join('\n'));
  const spill = unspill(raw, log);
  if (spill.spilled === 'rejected') return { ok: false, type: CALL_STATUS.spillRejected, ...spill };
  return { ok, type: res?.resultType, error: res?.error, ...spill };
}
