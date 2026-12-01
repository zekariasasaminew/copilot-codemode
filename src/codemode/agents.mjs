// Subagent tool lists, from Copilot's subagent events. A run from a subagent sees only the
// tools its list allows; a subagent whose list was never seen is refused, never given the main
// agent's tools. The main agent (no agentId) sees the session's tools, which Copilot already
// limits for a custom main agent.

// Built-in agents that run with every tool: Copilot emits subagent.started for them but never
// subagent.selected (checked in Copilot CLI 1.0.115-8; explore, code-review and rubber-duck do
// emit subagent.selected with their list).
const FULL_TOOLSET_AGENT_TYPES = ['general-purpose', 'task'];

// Copilot's tool aliases for custom agents, case-insensitive: each compatible alias stands for a
// primary alias, and each primary alias for the built-in tools run_code exposes under it.
const PRIMARY_ALIASES = { execute: ['bash', 'powershell'], read: ['view'], edit: ['edit', 'create'], search: ['grep', 'glob'], web: ['web_fetch'] };
const COMPATIBLE_ALIASES = { shell: 'execute', bash: 'execute', powershell: 'execute', notebookread: 'read', multiedit: 'edit', write: 'edit', notebookedit: 'edit', grep: 'search', glob: 'search', websearch: 'web', webfetch: 'web' };

// One tools-list entry and the tool names it covers, all lower case.
function expand(entry) {
  const name = entry.toLowerCase();
  return [name, ...(PRIMARY_ALIASES[COMPATIBLE_ALIASES[name] ?? name] ?? [])];
}

// Whether an agent's tools list (null: every tool) allows one catalog function. Entries match
// Copilot tool names (probe-list_items, view), server/tool, server/*, * and the aliases above.
function allowedBy(list) {
  if (list === null) return () => true;
  const entries = new Set(list.flatMap(expand));
  const listed = (name) => entries.has(name.toLowerCase());
  return (f) => listed('*') || listed(f.name) || (f.server !== undefined && (listed(`${f.server}/${f.tool}`) || listed(`${f.server}/*`)));
}

// Copilot's events for a subagent that finished, successfully or not.
export const SUBAGENT_ENDED_EVENTS = ['subagent.completed', 'subagent.failed'];

export function createAgentScopes() {
  const lists = new Map();
  const ended = (event) => lists.delete(event.agentId);
  const handlers = {
    'subagent.started': (event) => {
      if (FULL_TOOLSET_AGENT_TYPES.includes(event.data?.agentType)) lists.set(event.agentId, null);
    },
    'subagent.selected': (event) => lists.set(event.agentId, event.data?.tools ?? null),
    ...Object.fromEntries(SUBAGENT_ENDED_EVENTS.map((type) => [type, ended])),
  };

  // Applies one session event about a subagent.
  function observe(event) {
    if (event.agentId) handlers[event.type]?.(event);
  }

  return {
    events: Object.keys(handlers),
    observe,
    // Rebuilds the lists from the session history, for subagents that started before this
    // extension listened.
    replay: (history) => history.forEach(observe),
    // { kind: 'allowed', fns } with the catalog functions `agentId` may call (the whole catalog
    // for the main agent), or { kind: 'unknown-agent', message }.
    scope(fns, agentId) {
      if (agentId === undefined) return { kind: 'allowed', fns };
      if (!lists.has(agentId)) return { kind: 'unknown-agent', message: `run_code does not know which tools subagent ${agentId} may use, so it will not run.` };
      const allowed = allowedBy(lists.get(agentId));
      return { kind: 'allowed', fns: new Map([...fns].filter(([, f]) => allowed(f))) };
    },
  };
}
