// The `type` of a trace entry while its call is pending, when it ended without a result from
// the tool, or when its result was a spill notice run_code did not follow (spillRejected). A
// call that got a result carries the tool's result type instead (success, denied, failure, ...).
export const CALL_STATUS = Object.freeze({ queued: 'queued', sent: 'sent', cancelled: 'cancelled', timeout: 'timeout', error: 'error', spillRejected: 'spill-rejected' });

export const isCancelled = (t) => t.type === CALL_STATUS.cancelled;
// Sent, but the run ended before its result came back, so it may still complete.
export const isUnfinished = (t) => t.type === CALL_STATUS.sent;
const isPending = (t) => t.type === CALL_STATUS.queued || isUnfinished(t);
export const isFailed = (t) => !t.ok && !isCancelled(t) && !isPending(t);

// Calls the run actually sent to Copilot.
export const sentCalls = (trace) => trace.filter((t) => !isCancelled(t));
