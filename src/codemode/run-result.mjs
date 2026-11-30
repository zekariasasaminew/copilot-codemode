// What run_code sends back to the model, for a script that returned or failed.
const MAX_COMPLETED_LISTED = 20;

const logsOf = (run) => (run.logs.length ? { logs: run.logs } : {});

// After the script returned `value`, serialized as `full`.
export function successText(value, full, run, limits) {
  let result = value;
  let truncated;
  if (full.length > limits.returnChars) {
    result = `${full.slice(0, limits.returnChars)}…`;
    truncated = { totalChars: full.length, hint: 'Return a narrower projection; the full value is in $last for the next run.' };
  }
  const failed = run.trace.filter((t) => !t.ok).map((t) => `${t.fn}: ${t.type ?? 'error'}`);
  return JSON.stringify({ result, ...logsOf(run), calls: run.trace.length, ...(failed.length ? { failed } : {}), ...(truncated ? { truncated } : {}) });
}

export const failureText = (message, run) =>
  JSON.stringify({ error: message, ...logsOf(run), calls: run.trace.length, completed: run.trace.filter((t) => t.ok).map((t) => t.fn).slice(0, MAX_COMPLETED_LISTED) });
