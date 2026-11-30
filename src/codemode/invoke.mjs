// Host side of one run's tool calls: lookup, call budget, concurrency, per-call timeout,
// and the trace entry the ledger records for each call. When the run's `signal` aborts,
// calls still waiting for a slot are cancelled and never sent.
import { namespacesOf, qualifiedName } from './catalog.mjs';
import { oneLine } from './text.mjs';
import { normalizeResult } from './tool-result.mjs';

const MAX_SIBLINGS_LISTED = 40;
const ERROR_EXCERPT_CHARS = 1500;

class CallTimeout extends Error {}

// At most `concurrency` calls at once; the rest wait in order and are rejected when `signal` aborts.
function createLimiter(concurrency, signal) {
  let active = 0;
  const waiting = [];
  signal.addEventListener('abort', () => waiting.splice(0).forEach((w) => w.reject(signal.reason)), { once: true });
  return {
    acquire: () => (active < concurrency ? (active++, Promise.resolve()) : new Promise((resolve, reject) => waiting.push({ resolve, reject }))),
    release: () => (waiting.length ? waiting.shift().resolve() : active--),
  };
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

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function createInvoker({ fns, trace, execute, shapes, limits, log, signal }) {
  const limiter = createLimiter(limits.concurrency, signal);
  const queued = new Set();
  signal.addEventListener('abort', () => queued.forEach((t) => (t.type = 'cancelled')), { once: true });

  async function waitForSlot(t) {
    queued.add(t);
    try {
      await limiter.acquire();
    } finally {
      queued.delete(t);
    }
    // The slot can be handed over just before the run ends; give it back unused.
    if (signal.aborted) {
      limiter.release();
      throw signal.reason;
    }
  }

  // The tool's raw result. A call that throws or times out keeps its kind in `t.type`.
  async function send(entry, args, t) {
    try {
      return await withTimeout(execute({ name: entry.name, arguments: args ?? {} }), limits.callTimeoutMs);
    } catch (err) {
      if (!(err instanceof CallTimeout)) {
        t.type = 'error';
        throw err;
      }
      t.type = 'timeout';
      throw new Error(`${t.fn} timed out after ${limits.callTimeoutMs} ms. It may still complete: check its effect before retrying it.`);
    }
  }

  return async function invoke(ns, fn, args) {
    if (signal.aborted) throw signal.reason;
    // `ns` is empty when the script used callTool(name).
    const entry = ns ? findByQualifiedName(fns, ns, fn) : findByToolName(fns, fn);
    if (trace.length >= limits.maxCalls) throw new Error(`Call budget exhausted (${limits.maxCalls} calls per run)`);
    const t = { fn: qualifiedName(entry), method: args?.method, ms: 0, chars: 0, ok: false };
    trace.push(t);
    await waitForSlot(t);
    const t0 = Date.now();
    try {
      const r = normalizeResult(await send(entry, args, t), log);
      t.chars = r.text?.length ?? 0;
      t.type = r.type ?? 'success';
      if (r.spilled) t.spilled = true;
      if (!r.ok) throw new Error(`${t.fn} ${r.type ?? 'failed'}: ${oneLine(r.error || r.text, ERROR_EXCERPT_CHARS)}`);
      t.ok = true;
      const value = parseJson(r.text);
      shapes.learn(t.fn, args, value);
      return value;
    } finally {
      t.ms = Date.now() - t0;
      limiter.release();
    }
  };
}
