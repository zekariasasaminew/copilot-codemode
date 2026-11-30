// What run_code sends back to the model, for a script that returned or failed.
import { isCancelled, isFailed, isUnfinished, sentCalls } from './call-status.mjs';

const MAX_COMPLETED_LISTED = 20;

const countByFunction = (entries) => entries.reduce((counts, t) => ({ ...counts, [t.fn]: (counts[t.fn] ?? 0) + 1 }), {});

// The given fields in order, without the ones that are undefined or empty.
const nonEmpty = (fields) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && (typeof v !== 'object' || Object.keys(v).length)));

// Calls the run left behind: never sent, or sent without waiting for their result.
const leftBehind = (run) => ({ cancelled: countByFunction(run.trace.filter(isCancelled)), unfinished: countByFunction(run.trace.filter(isUnfinished)) });

// `rest` serialized with the result JSON text in front of it, unparsed: the host never
// re-parses the result, which may be nested deeper than the host's JSON can handle.
const withRawResult = (json, rest) => `{"result":${json},${JSON.stringify(rest).slice(1)}`;

export function successText(json, run, { returnChars, truncationHint, warnings }) {
  const truncated = json.length > returnChars ? { totalChars: json.length, hint: truncationHint } : undefined;
  const result = truncated ? JSON.stringify(`${json.slice(0, returnChars)}…`) : json;
  const failed = run.trace.filter(isFailed).map((t) => `${t.fn}: ${t.type}`);
  return withRawResult(result, nonEmpty({ logs: run.logs, calls: sentCalls(run.trace).length, failed, truncated, ...leftBehind(run), warnings }));
}

export const failureText = (message, run) =>
  JSON.stringify({
    error: message,
    ...nonEmpty({ logs: run.logs }),
    calls: sentCalls(run.trace).length,
    completed: run.trace.filter((t) => t.ok).map((t) => t.fn).slice(0, MAX_COMPLETED_LISTED),
    ...nonEmpty(leftBehind(run)),
  });

// A failed tool result, as Copilot expects it from a tool handler.
export const toolFailure = (text, error) => ({ textResultForLlm: text, resultType: 'failure', error });
