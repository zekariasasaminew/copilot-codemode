// One JSON line per run. scripts/savings.mjs and bench/bench.mjs read at, ok, session,
// calls, keptChars, returnedChars and trace, so keep those fields stable. calls counts the
// calls the run sent; the trace also lists the ones it cancelled.
import { appendFileSync, existsSync, readFileSync, renameSync, statSync } from 'node:fs';
import { sentCalls } from './call-status.mjs';

// What the run sent back to the model, its result or error. It can hold tool output, so it is
// kept only when the policy sets returnedChars above 0.
const runOutput = ({ text, error }, returnedChars) => (returnedChars > 0 ? { error, returned: text.slice(0, returnedChars) } : {});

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
      ...runOutput({ text, error }, policy.returnedChars),
      trace: run.trace,
    };
    rotateIfFull(files, policy.maxBytes, log);
    appendFileSync(files.ledger, `${JSON.stringify(line)}\n`);
  };
}

// Every run in the ledger, the rotated copy's older runs first.
export const readLedgerRuns = (files) =>
  [files.ledgerRotated, files.ledger]
    .filter(existsSync)
    .flatMap((file) => readFileSync(file, 'utf8').split(/\r?\n/))
    .filter(Boolean)
    .map((line) => JSON.parse(line));
