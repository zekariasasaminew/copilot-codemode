import { appendFileSync } from 'node:fs';

// One JSON line per run. scripts/savings.mjs and bench/ read calls, keptChars,
// returnedChars and trace, so keep those fields stable.
export function createLedger({ file, sessionId }) {
  return function record({ ok, started, trace, returnedChars, error, returned }) {
    const keptChars = trace.reduce((n, t) => n + t.chars, 0);
    appendFileSync(
      file,
      `${JSON.stringify({ at: new Date(started).toISOString(), session: sessionId(), ok, ms: Date.now() - started, calls: trace.length, keptChars, returnedChars, error, returned: returned?.slice(0, 4000), trace })}\n`,
    );
  };
}
