// Code mode for GitHub Copilot.
// The model writes one TypeScript snippet; it runs in a QuickJS (WASM) sandbox with no
// ambient authority. Every tool call the snippet makes goes back through Copilot's own
// invocation pipeline (session.rpc.tools.execute), so Copilot's permission rules, hooks,
// MCP connections and credentials apply to each inner call.
import * as nodeModule from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgentScopes, SUBAGENT_ENDED_EVENTS } from './agents.mjs';
import { createCatalog } from './catalog.mjs';
import { readConfig } from './config.mjs';
import { createLedger } from './ledger.mjs';
import { createLog } from './log.mjs';
import { toolFailure } from './run-result.mjs';
import { createSandbox } from './sandbox.mjs';
import { importSdk } from './sdk.mjs';
import { searchFunctions } from './search.mjs';
import { createShapeStore } from './shapes.mjs';

const sdk = await importSdk();

const here = path.dirname(fileURLToPath(import.meta.url));
const config = readConfig(process.env);
mkdirSync(config.dataDir, { recursive: true });
const log = createLog(config.files.log);

// The session exists only once joinSession resolves, after the tools are registered.
let session;
const catalog = createCatalog({ currentTools: async () => (await session.rpc.tools.getCurrentMetadata())?.tools, log });
const scopes = createAgentScopes();
// Copilot starts this extension on the first run_code call, often from a subagent that started
// before the extension listened, so the session history is replayed once after joining.
let historyReplayed;
const historyRead = new Promise((resolve) => {
  historyReplayed = resolve;
});
const toolsFor = async (agentId) => {
  await historyRead;
  return scopes.scope(await catalog.load(), agentId);
};
const shapes = createShapeStore({ file: config.files.shapes, log });
const sandbox = createSandbox({
  toolsFor,
  shapes,
  execute: (request) => session.rpc.tools.execute(request),
  record: createLedger({ files: config.files, policy: config.ledger, currentSessionId: () => session?.sessionId, log }),
  limits: config.limits,
  log,
});

// search_functions for the calling agent, refused for an unknown subagent as run_code is.
async function searchFor(args, invocation) {
  const scope = await toolsFor(invocation?.agentId);
  switch (scope.kind) {
    case 'allowed':
      return searchFunctions(scope.fns, shapes, args ?? {});
    case 'unknown-agent':
      return toolFailure(scope.message, scope.message);
    default:
      throw new Error(`Unknown agent scope: ${scope.kind}`);
  }
}

// Declarations live in extension.json so Copilot can advertise the tools before this
// process starts; registering the same objects here keeps the two from drifting.
// run_code itself skips Copilot's prompt: it has no effects of its own, and every inner
// call it makes goes through Copilot's permission rules, prompts and hooks.
const manifest = JSON.parse(readFileSync(path.join(here, 'extension.json'), 'utf8'));
const handlers = {
  run_code: (args, invocation) => sandbox.runCode(args ?? {}, invocation),
  search_functions: searchFor,
};

session = await sdk.joinSession({
  tools: manifest.tools.map((t) => ({ ...t, handler: handlers[t.name] })),
});
for (const type of scopes.events) session.on(type, scopes.observe);
for (const type of SUBAGENT_ENDED_EVENTS) session.on(type, (event) => sandbox.forget(event.agentId));
// A history that cannot be read leaves only the live events: unknown subagents stay refused.
Promise.resolve()
  .then(() => session.getEvents())
  .then(scopes.replay)
  .catch((err) => log('session history unreadable', err.message))
  .finally(historyReplayed);
log('joined', { node: process.version, strip: typeof nodeModule.stripTypeScriptTypes, session: session.sessionId });
