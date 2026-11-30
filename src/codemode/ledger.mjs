// One JSON line per run. scripts/savings.mjs and bench/bench.mjs read at, ok, session,
// calls, keptChars, returnedChars and trace, so keep those fields stable. calls counts the
// calls the run sent; the trace also lists the ones it cancelled.
import { appendFileSync } from 'node:fs';
import { sentCalls } from './call-status.mjs';

const RETURNED_EXCERPT_CHARS = 4000;

export function createLedger({ file, currentSessionId }) {
  return function record({ ok, run, text, error }) {
    const keptChars = run.trace.reduce((n, t) => n + t.chars, 0);
    appendFileSync(
      file,
      `${JSON.stringify({ at: new Date(run.started).toISOString(), session: currentSessionId(), agent: run.agentId, ok, ms: Date.now() - run.started, calls: sentCalls(run.trace).length, keptChars, returnedChars: text.length, error, returned: text.slice(0, RETURNED_EXCERPT_CHARS), trace: run.trace })}\n`,
    );
  };
}
