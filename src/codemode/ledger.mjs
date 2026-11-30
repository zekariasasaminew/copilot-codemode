// One JSON line per run. scripts/savings.mjs and bench/bench.mjs read at, ok, session,
// calls, keptChars, returnedChars and trace, so keep those fields stable. calls counts the
// calls the run sent; the trace also lists the ones it cancelled. What the run sent back to
// the model (its result, or its error) can hold tool output, so a line keeps it only when
// the policy's returnedChars is above 0.
import { appendFileSync, renameSync, statSync } from 'node:fs';
import { sentCalls } from './call-status.mjs';

// Moves a full ledger to ledgerRotated, replacing the older copy. Another Copilot process may
// have moved it first, so a missing file is not an error; any other failure only delays the
// move to the next run.
function rotateIfFull({ ledger, ledgerRotated }, maxBytes, log) {
  try {
    if (statSync(ledger).size > maxBytes) renameSync(ledger, ledgerRotated);
  } catch (err) {
    if (err.code !== 'ENOENT') log('ledger not rotated', err.message);
  }
}

export function createLedger({ files, policy, currentSessionId, log }) {
  const keepsReturned = policy.returnedChars > 0;
  return function record({ ok, run, text, error }) {
    const keptChars = run.trace.reduce((n, t) => n + t.chars, 0);
    const line = {
      at: new Date(run.started).toISOString(),
      session: currentSessionId(),
      agent: run.agentId,
      ok,
      ms: Date.now() - run.started,
      calls: sentCalls(run.trace).length,
      keptChars,
      returnedChars: text.length,
      ...(keepsReturned && { error, returned: text.slice(0, policy.returnedChars) }),
      trace: run.trace,
    };
    rotateIfFull(files, policy.maxBytes, log);
    appendFileSync(files.ledger, `${JSON.stringify(line)}\n`);
  };
}