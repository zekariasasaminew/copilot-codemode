// Host side of one run's tool calls: lookup, call budget, concurrency, per-call timeout,
// and the trace entry the ledger records for each call. When the run's `signal` aborts,
// calls still waiting for a slot are cancelled and never sent.
import { innerCallId } from '../inner-call-id.mjs';
import { CALL_STATUS } from './call-status.mjs';
import { namespacesOf, qualifiedName } from './catalog.mjs';
import { shapeMethod } from './shapes.mjs';
import { oneLine } from './text.mjs';
import { normalizeResult } from './tool-result.mjs';

const MAX_SIBLINGS_LISTED = 40;
const ERROR_EXCERPT_CHARS = 1500;

class CallTimeout extends Error {}

// At most `concurrency` calls at once; the rest wait in order. When `signal` aborts, every
// waiting call is cancelled at once: its `onCancel` runs synchronously and acquire() rejects.
function createLimiter(concurrency, signal) {
  let active = 0;
  const waiting = [];
  signal.addEventListener(
    'abort',
    () =>
      waiting.splice(0).forEach((w) => {
        w.onCancel();
        w.reject(signal.reason);
      }),
    { once: true },
  );
  const release = () => (waiting.length ? waiting.shift().resolve() : active--);
  async function acquire({ onCancel }) {
    if (active < concurrency) active++;
    else await new Promise((resolve, reject) => waiting.push({ resolve, reject, onCancel }));
    // A slot handed over just before the abort is given back unused.
    if (signal.aborted) {
      onCancel();
      release();
      throw signal.reason;
    }
  }
  return { acquire, release };
}

const unknownFunction = (name, hint) => new Error(`Unknown function ${name}. ${hint}`);
const namespacesHint = (fns) => `Namespaces: ${namespacesOf(fns).join(', ')}`;

function findByQualifiedName(fns, ns, fn) {
  const qualified = qualifiedName({ ns, fn });
  const entry = fns.get(qualified);
  if (entry) return entry;
  const siblings = [...fns.values()].filter((f) => f.ns === ns).map((f) => f.fn);
  throw unknownFunction(qualified, siblings.length ? `${ns} has: ${siblings.slice(0, MAX_SIBLINGS_LISTED).join(', ')}` : namespacesHint(fns));
}

// callTool(name) looks a tool up by Copilot's own name.
function findByToolName(fns, name) {
  const entry = [...fns.values()].find((f) => f.name === name);
  if (entry) return entry;
  throw unknownFunction(name, namespacesHint(fns));
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CallTimeout()), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// The trace type and the error the script sees when a call throws or times out.
const callFailure = (err, fn, timeoutMs) =>
  err instanceof CallTimeout
    ? { type: CALL_STATUS.timeout, error: new Error(`${fn} timed out after ${timeoutMs} ms. It may still complete: check its effect before retrying it.`) }
    : { type: CALL_STATUS.error, error: err };

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function createInvoker({ fns, trace, execute, shapes, limits, log, signal, callId }) {
  const limiter = createLimiter(limits.concurrency, signal);
  // Inner call n of run_code call X has the id X/n, so hooks, permission prompts and the
  // ledger can tie it to the script that made it.
  const idOfCall = (n) => (callId === undefined ? undefined : innerCallId(callId, n));
  return async function invoke(ns, fn, args) {
    if (signal.aborted) throw signal.reason;
    // `ns` is empty when the script used callTool(name).
    const entry = ns ? findByQualifiedName(fns, ns, fn) : findByToolName(fns, fn);
    if (trace.length >= limits.maxCalls) throw new Error(`Call budget exhausted (${limits.maxCalls} calls per run)`);
    const t = { fn: qualifiedName(entry), toolCallId: idOfCall(trace.length + 1), method: args?.method, ms: 0, chars: 0, ok: false, type: CALL_STATUS.queued };
    trace.push(t);
    await limiter.acquire({ onCancel: () => (t.type = CALL_STATUS.cancelled) });
    const t0 = Date.now();
    try {
      t.type = CALL_STATUS.sent;
      const raw = await withTimeout(execute({ name: entry.name, arguments: args ?? {}, toolCallId: t.toolCallId }), limits.callTimeoutMs).catch((err) => {
        const failure = callFailure(err, t.fn, limits.callTimeoutMs);
        t.type = failure.type;
        throw failure.error;
      });
      const r = normalizeResult(raw, log);
      t.chars = r.text?.length ?? 0;
      t.type = r.type ?? 'success';
      if (r.spilled) t.spilled = true;
      if (!r.ok) throw new Error(`${t.fn} ${r.type ?? 'failed'}: ${oneLine(r.error || r.text, ERROR_EXCERPT_CHARS)}`);
      t.ok = true;
      const value = parseJson(r.text);
      shapes.learn(t.fn, shapeMethod(entry.schema, args), value);
      return value;
    } finally {
      t.ms = Date.now() - t0;
      limiter.release();
    }
  };
}
