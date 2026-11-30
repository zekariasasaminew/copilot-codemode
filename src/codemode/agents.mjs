// Subagent tool lists, from Copilot's subagent.selected events. A run from a subagent sees only
// the tools its list allows; a subagent whose list was never seen is refused, never given the
// main agent's tools. The main agent (no agentId) sees the session's tools, which Copilot
// already limits for a custom main agent.

// Custom agent aliases for built-in tools.
const ALIASES = { read: ['view'], search: ['grep', 'glob'], edit: ['edit', 'create'], execute: ['bash', 'powershell'], shell: ['bash', 'powershell'], web: ['web_fetch'] };

export class UnknownAgent extends Error {}

// Whether an agent's tools list (null: every tool) allows one catalog function. Entries match
// Copilot tool names (probe-list_items, view), server/tool, server/*, * and built-in aliases.
function allowedBy(list) {
  if (list === null) return () => true;
  const entries = new Set(list.flatMap((entry) => [entry.toLowerCase(), ...(ALIASES[entry.toLowerCase()] ?? [])]));
  const listed = (name) => entries.has(name.toLowerCase());
  return (f) => listed('*') || listed(f.name) || (f.server !== undefined && (listed(`${f.server}/${f.tool}`) || listed(`${f.server}/*`)));
}

export const SUBAGENT_SELECTED = 'subagent.selected';
export const SUBAGENT_ENDED = ['subagent.completed', 'subagent.failed'];

export function createAgentScopes() {
  const lists = new Map();

  // Applies one session event: a selected subagent's list, or the end of a subagent.
  function observe(event) {
    if (!event.agentId) return;
    if (event.type === SUBAGENT_SELECTED) lists.set(event.agentId, event.data?.tools ?? null);
    if (SUBAGENT_ENDED.includes(event.type)) lists.delete(event.agentId);
  }

  return {
    observe,
    knows: (agentId) => lists.has(agentId),
    // Rebuilds the lists from the session history, for subagents selected before this
    // extension listened.
    replay: (events) => events.forEach(observe),
    // The catalog functions `agentId` may call; the whole catalog for the main agent.
    scope(fns, agentId) {
      if (agentId === undefined) return fns;
      if (!lists.has(agentId)) throw new UnknownAgent(`run_code does not know which tools subagent ${agentId} may use, so it will not run.`);
      const allowed = allowedBy(lists.get(agentId));
      return new Map([...fns].filter(([, f]) => allowed(f)));
    },
  };
}
