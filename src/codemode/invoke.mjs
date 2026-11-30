// Host side of one run's tool calls: lookup, call budget, concurrency, per-call timeout,
// and the trace entry the ledger records for each call.
import { namespacesOf, qualifiedName } from './catalog.mjs';
import { oneLine } from './text.mjs';
import { sleep } from './timing.mjs';
import { normalizeResult } from './tool-result.mjs';

const MAX_SIBLINGS_LISTED = 40;
const ERROR_EXCERPT_CHARS = 1500;

function createLimiter(concurrency) {
  let active = 0;
  const waiting = [];
  return {
    acquire: () => (active < concurrency ? (active++, Promise.resolve()) : new Promise((r) => waiting.push(r))),
    release: () => (waiting.length ? waiting.shift()() : active--),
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

const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    sleep(ms).then(() => {
      throw new Error(`timed out after ${ms} ms`);
    }),
  ]);

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function createInvoker({ fns, trace, execute, shapes, limits, log }) {
  const limiter = createLimiter(limits.concurrency);
  return async function invoke(ns, fn, args) {
    // `ns` is empty when the script used callTool(name).
    const entry = ns ? findByQualifiedName(fns, ns, fn) : findByToolName(fns, fn);
    if (trace.length >= limits.maxCalls) throw new Error(`Call budget exhausted (${limits.maxCalls} calls per run)`);
    const t = { fn: qualifiedName(entry), method: args?.method, ms: 0, chars: 0, ok: false };
    trace.push(t);
    await limiter.acquire();
    const t0 = Date.now();
    try {
      const r = normalizeResult(await withTimeout(execute({ name: entry.name, arguments: args ?? {} }), limits.callTimeoutMs), log);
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
