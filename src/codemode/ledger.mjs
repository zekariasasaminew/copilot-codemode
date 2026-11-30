import { appendFileSync } from 'node:fs';

const RETURNED_EXCERPT_CHARS = 4000;

// One JSON line per run. scripts/savings.mjs and bench/bench.mjs read at, ok, session,
// calls, keptChars, returnedChars and trace, so keep those fields stable.
export function createLedger({ file, currentSessionId }) {
  return function record({ ok, started, trace, returnedChars, error, returned }) {
    const keptChars = trace.reduce((n, t) => n + t.chars, 0);
    appendFileSync(
      file,
      `${JSON.stringify({ at: new Date(started).toISOString(), session: currentSessionId(), ok, ms: Date.now() - started, calls: trace.length, keptChars, returnedChars, error, returned: returned?.slice(0, RETURNED_EXCERPT_CHARS), trace })}\n`,
    );
  };
}
