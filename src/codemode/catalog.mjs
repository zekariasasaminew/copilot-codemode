import { ident } from './syntax.mjs';
import { sleep } from './timing.mjs';

const SELF = new Set(['run_code', 'search_functions']);
const BUILTINS = new Set(['view', 'grep', 'glob', 'powershell', 'bash', 'web_fetch', 'edit', 'create']);
const CACHE_MS = 15_000;
// The tool list can be empty for a moment while the session starts.
const READY_ATTEMPTS = 40;
const READY_DELAY_MS = 250;

export const qualifiedName = ({ ns, fn }) => `${ns}.${fn}`;

export const namespacesOf = (fns) => [...new Set([...fns.values()].map((f) => f.ns))];

// Where one of Copilot's tools sits in the sandbox, or null when run_code does not expose it.
function placeOf(tool) {
  if (SELF.has(tool.name)) return null;
  if (tool.mcpServerName) return { ns: ident(tool.mcpServerName), fn: ident(tool.mcpToolName ?? tool.name) };
  if (BUILTINS.has(tool.name)) return { ns: 'builtin', fn: ident(tool.name) };
  return null;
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
