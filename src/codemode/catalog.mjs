// The session's tools as sandbox functions, `<namespace>.<function>`: MCP tools under their
// server's namespace, allowed built-ins under `builtin`. A server or tool whose name is
// already a valid identifier that the sandbox does not need keeps it; any other name is
// cleaned up and suffixed so it never takes a kept name, a sandbox name or another
// suffixed name.
import { isSandboxName } from './sandbox-names.mjs';
import { ident } from './syntax.mjs';
import { sleep } from './timing.mjs';

const SELF = new Set(['run_code', 'search_functions']);
const BUILTINS = new Set(['view', 'grep', 'glob', 'powershell', 'bash', 'web_fetch', 'edit', 'create']);
const BUILTIN_NAMESPACE = 'builtin';
const isReservedNamespace = (id) => id === BUILTIN_NAMESPACE || isSandboxName(id);
const CACHE_MS = 15_000;
// The tool list can be empty for a moment while the session starts.
const READY_ATTEMPTS = 40;
const READY_DELAY_MS = 250;

export const qualifiedName = ({ ns, fn }) => `${ns}.${fn}`;

export const namespacesOf = (fns) => [...new Set([...fns.values()].map((f) => f.ns))];

const isExposed = (tool) => !SELF.has(tool.name) && (Boolean(tool.mcpServerName) || BUILTINS.has(tool.name));

// `base`, or the first of base_2, base_3, ... that is not in `used`.
function unused(base, used) {
  let name = base;
  for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
  return name;
}

// A sandbox name for each raw name. Valid identifiers that are not `reserved` keep their
// name; the rest are assigned in sorted order, so the result does not depend on the order of
// the tool list. A reserved name gets an _mcp suffix, a clash a numbered one.
function assignNames(raws, { reserved, taken }) {
  const isKept = (raw) => ident(raw) === raw && !reserved(raw);
  const names = new Map(raws.filter(isKept).map((raw) => [raw, raw]));
  const used = new Set([...taken, ...names.values()]);
  for (const raw of raws.filter((r) => !isKept(r)).sort()) {
    const id = ident(raw);
    const name = unused(reserved(id) ? `${id.replace(/^_+/, '')}_mcp` : id, used);
    names.set(raw, name);
    used.add(name);
  }
  return names;
}

// Where each exposed tool sits in the sandbox, plus the names that needed a suffix.
export function placeTools(tools) {
  const exposed = tools.filter(isExposed);
  const servers = [...new Set(exposed.map((t) => t.mcpServerName).filter(Boolean))];
  const namespaces = assignNames(servers, { reserved: isReservedNamespace, taken: [BUILTIN_NAMESPACE] });
  const namespaceOf = (t) => (t.mcpServerName ? namespaces.get(t.mcpServerName) : BUILTIN_NAMESPACE);
  const toolNameOf = (t) => t.mcpToolName ?? t.name;
  const functions = new Map(
    [...new Set(exposed.map(namespaceOf))].map((ns) => {
      const inNamespace = exposed.filter((t) => namespaceOf(t) === ns).map(toolNameOf);
      return [ns, assignNames(inNamespace, { reserved: () => false, taken: [] })];
    }),
  );
  const places = exposed.map((t) => {
    const ns = namespaceOf(t);
    const fn = functions.get(ns).get(toolNameOf(t));
    return { tool: t, ns, fn, server: t.mcpServerName, toolName: toolNameOf(t), renamed: fn !== ident(toolNameOf(t)) };
  });
  return {
    places,
    renamedNamespaces: servers.filter((s) => namespaces.get(s) !== ident(s)).map((server) => ({ server, namespace: namespaces.get(server) })),
    renamedFunctions: places.filter((p) => p.renamed).map((p) => ({ tool: p.tool.name, function: qualifiedName(p) })),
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
    const { places, renamedNamespaces, renamedFunctions } = placeTools(tools ?? []);
    renamedNamespaces.forEach((r) => log('namespace renamed', r));
    renamedFunctions.forEach((r) => log('function renamed', r));
    const fns = new Map(
      places.map(({ tool: t, ns, fn, server, toolName, renamed }) => [
        qualifiedName({ ns, fn }),
        { ns, fn, server, tool: toolName, renamed, name: t.name, description: t.description ?? '', schema: t.input_schema ?? { type: 'object' }, deferred: !!t.deferLoading },
      ]),
    );
    cache = { fns, at: Date.now() };
    log('catalog', { tools: tools?.length ?? 0, exposed: fns.size, deferred: [...fns.values()].filter((f) => f.deferred).length });
    return fns;
  }

  return { load };
}
