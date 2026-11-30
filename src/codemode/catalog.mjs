// The session's tools as sandbox functions, `<namespace>.<function>`: MCP tools under their
// server's namespace, allowed built-ins under `builtin`. Names never shadow each other or a
// name the sandbox defines: a clash gets a suffix and a log line.
import { ident } from './syntax.mjs';
import { sleep } from './timing.mjs';

const SELF = new Set(['run_code', 'search_functions']);
const BUILTINS = new Set(['view', 'grep', 'glob', 'powershell', 'bash', 'web_fetch', 'edit', 'create']);
const BUILTIN_NAMESPACE = 'builtin';
// QuickJS's global names, plus the globals run_code adds. Names starting with __ belong to
// run_code's own helpers.
const SANDBOX_GLOBALS = new Set([
  ...['state', '$last', 'console', 'callTool'],
  ...['AggregateError', 'Array', 'ArrayBuffer', 'BigInt', 'BigInt64Array', 'BigUint64Array', 'Boolean', 'DataView', 'Date', 'Error', 'EvalError', 'FinalizationRegistry'],
  ...['Float16Array', 'Float32Array', 'Float64Array', 'Function', 'Infinity', 'Int16Array', 'Int32Array', 'Int8Array', 'InternalError', 'Iterator', 'JSON', 'Map', 'Math'],
  ...['NaN', 'Number', 'Object', 'Promise', 'Proxy', 'RangeError', 'ReferenceError', 'Reflect', 'RegExp', 'Set', 'SharedArrayBuffer', 'String', 'Symbol', 'SyntaxError'],
  ...['TypeError', 'URIError', 'Uint16Array', 'Uint32Array', 'Uint8Array', 'Uint8ClampedArray', 'WeakMap', 'WeakRef', 'WeakSet', 'decodeURI', 'decodeURIComponent'],
  ...['encodeURI', 'encodeURIComponent', 'escape', 'eval', 'globalThis', 'isFinite', 'isNaN', 'parseFloat', 'parseInt', 'undefined', 'unescape'],
]);
const isTaken = (id) => id === BUILTIN_NAMESPACE || SANDBOX_GLOBALS.has(id) || id.startsWith('__');
const CACHE_MS = 15_000;
// The tool list can be empty for a moment while the session starts.
const READY_ATTEMPTS = 40;
const READY_DELAY_MS = 250;

export const qualifiedName = ({ ns, fn }) => `${ns}.${fn}`;

export const namespacesOf = (fns) => [...new Set([...fns.values()].map((f) => f.ns))];

// `base`, or the first of base_2, base_3, ... that is not in `used`.
function unused(base, used) {
  let name = base;
  for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
  return name;
}

// Assigns namespaces and function names for one tool list, in list order, so the first of
// two clashing names keeps it.
function createNamer(log) {
  const namespaces = new Map();
  const functions = new Map([[BUILTIN_NAMESPACE, new Set()]]);

  function namespaceOf(server) {
    if (namespaces.has(server)) return namespaces.get(server);
    const id = ident(server);
    const ns = unused(isTaken(id) ? `${id.replace(/^_+/, '')}_mcp` : id, functions);
    namespaces.set(server, ns);
    functions.set(ns, new Set());
    if (ns !== id) log('namespace renamed', { server, namespace: ns });
    return ns;
  }

  function functionOf(ns, tool) {
    const id = ident(tool);
    const fn = unused(id, functions.get(ns));
    functions.get(ns).add(fn);
    if (fn !== id) log('function renamed', { tool, function: qualifiedName({ ns, fn }) });
    return fn;
  }

  // Where one of Copilot's tools sits in the sandbox, or null when run_code does not expose it.
  return function placeOf(tool) {
    if (SELF.has(tool.name)) return null;
    if (tool.mcpServerName) {
      const ns = namespaceOf(tool.mcpServerName);
      return { ns, fn: functionOf(ns, tool.mcpToolName ?? tool.name), server: tool.mcpServerName, tool: tool.mcpToolName ?? tool.name };
    }
    if (BUILTINS.has(tool.name)) return { ns: BUILTIN_NAMESPACE, fn: functionOf(BUILTIN_NAMESPACE, tool.name), tool: tool.name };
    return null;
  };
}

// The session's current tools as sandbox functions keyed by their qualified name, cached
// briefly. `currentTools` returns Copilot's tool metadata list.
export function createCatalog({ currentTools, log }) {
  let cache = { fns: new Map(), at: 0 };

  async function readTools() {
    let tools = null;
    for (let i = 0; i < READY_ATTEMPTS && !tools?.length; i++) {
      tools = await currentTools();
      if (!tools?.length) await sleep(READY_DELAY_MS);
    }
    return tools;
  }

  async function load() {
    if (Date.now() - cache.at < CACHE_MS && cache.fns.size) return cache.fns;
    const tools = await readTools();
    const placeOf = createNamer(log);
    const fns = new Map();
    for (const t of tools ?? []) {
      const place = placeOf(t);
      if (!place) continue;
      fns.set(qualifiedName(place), { ...place, name: t.name, description: t.description ?? '', schema: t.input_schema ?? { type: 'object' }, deferred: !!t.deferLoading });
    }
    cache = { fns, at: Date.now() };
    log('catalog', { tools: tools?.length ?? 0, exposed: fns.size, deferred: [...fns.values()].filter((f) => f.deferred).length });
    return fns;
  }

  return { load };
}
