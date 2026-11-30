// What run_code sends back to the model, for a script that returned or failed.
const MAX_COMPLETED_LISTED = 20;

const isCancelled = (t) => t.type === 'cancelled';
// Sent, but the run ended before its result came back, so it may still complete.
const isUnfinished = (t) => t.type === undefined;
const isFailed = (t) => !t.ok && !isCancelled(t) && !isUnfinished(t);

const countByFunction = (entries) => entries.reduce((counts, t) => ({ ...counts, [t.fn]: (counts[t.fn] ?? 0) + 1 }), {});

// The given fields in order, without the ones that are undefined or empty.
const nonEmpty = (fields) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && (typeof v !== 'object' || Object.keys(v).length)));

// Calls the run left behind: never sent, or sent without waiting for their result.
const leftBehind = (run) =>
  nonEmpty({ cancelled: countByFunction(run.trace.filter(isCancelled)), unfinished: countByFunction(run.trace.filter(isUnfinished)) });

// After the script returned `json` (its result as JSON text), which goes out unparsed.
export function successText(json, run, { returnChars, truncationHint, warnings }) {
  const truncated = json.length > returnChars ? { totalChars: json.length, hint: truncationHint } : undefined;
  const result = truncated ? JSON.stringify(`${json.slice(0, returnChars)}…`) : json;
  const failed = run.trace.filter(isFailed).map((t) => `${t.fn}: ${t.type}`);
  const rest = { ...nonEmpty({ logs: run.logs }), calls: run.trace.length, ...nonEmpty({ failed, truncated }), ...leftBehind(run), ...nonEmpty({ warnings }) };
  return `{"result":${result},${JSON.stringify(rest).slice(1)}`;
}

export const failureText = (message, run) =>
  JSON.stringify({
    error: message,
    ...nonEmpty({ logs: run.logs }),
    calls: run.trace.length,
    completed: run.trace.filter((t) => t.ok).map((t) => t.fn).slice(0, MAX_COMPLETED_LISTED),
    ...leftBehind(run),
  });
