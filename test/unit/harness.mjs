// Loads the shipped bundle (extensions/codemode/extension.mjs) in this process under a
// scriptable fake Copilot session, so tests drive run_code and search_functions without the
// real CLI. Each load is a fresh module instance with its own temp data folder.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { queueSession } from './fake-sdk.mjs';

const FAKE_SDK = new URL('./fake-sdk.mjs', import.meta.url).href;
const SDK_SPECIFIERS = new Set(['@github/copilot-sdk/extension', '@microsoft/copilot-sdk/extension']);
registerHooks({
  resolve: (specifier, context, next) => (SDK_SPECIFIERS.has(specifier) ? { url: FAKE_SDK, shortCircuit: true } : next(specifier, context)),
});

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUNDLE = pathToFileURL(path.join(ROOT, 'extensions', 'codemode', 'extension.mjs')).href;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tempDirs = [];
process.on('exit', () => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

export function tempDataDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codemode-unit-'));
  tempDirs.push(dir);
  return dir;
}

export const success = (value) => ({ resultType: 'success', textResultForLlm: typeof value === 'string' ? value : JSON.stringify(value) });
export const denied = (reason) => ({ resultType: 'denied', textResultForLlm: reason, error: reason });

// A tool the fake session offers. With `server` it is an MCP tool named `<server>-<name>`,
// otherwise a built-in. `run(args, request)` returns its result; `delayMs` delays it.
export const tool = ({ server, name, run = () => success(null), description = '', schema = { type: 'object' }, delayMs = 0 }) => ({
  fullName: server ? `${server}-${name}` : name,
  metadata: { name: server ? `${server}-${name}` : name, mcpServerName: server, mcpToolName: server ? name : undefined, description, input_schema: schema },
  run,
  delayMs,
});

// The session object the extension sees, plus what tests inspect: every execute request in
// `calls` (with start and end times) and `emit` for session events such as subagent.selected.
function createFakeSession({ tools, sessionId }) {
  const byName = new Map(tools.map((t) => [t.fullName, t]));
  const calls = [];
  const listeners = [];
  async function execute(request) {
    const call = { ...request, startedAt: Date.now() };
    calls.push(call);
    const t = byName.get(request.name);
    await sleep(t?.delayMs ?? 0);
    const result = t ? await t.run(request.arguments, request) : { resultType: 'failure', textResultForLlm: `No tool named ${request.name}` };
    call.endedAt = Date.now();
    return result;
  }
  const session = {
    sessionId,
    rpc: { tools: { getCurrentMetadata: async () => ({ tools: tools.map((t) => t.metadata) }), execute } },
    on: (type, handler) => {
      const entry = { type, handler };
      listeners.push(entry);
      return () => listeners.splice(listeners.indexOf(entry), 1);
    },
  };
  const emit = (type, data) => listeners.filter((l) => l.type === type).forEach((l) => l.handler({ type, data }));
  return { session, calls, emit };
}

// Sets the extension's environment for the duration of `load`: the given variables, and no
// other CODEMODE_* variable from the developer's shell.
async function withEnv(vars, load) {
  const saved = Object.fromEntries(Object.keys(process.env).filter((k) => k.startsWith('CODEMODE_')).map((k) => [k, process.env[k]]));
  for (const k of Object.keys(saved)) delete process.env[k];
  Object.assign(process.env, vars);
  try {
    return await load();
  } finally {
    for (const k of Object.keys(vars)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

const readJsonLines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : []);

// run_code returns its JSON text on success and a failure result object otherwise.
const readRun = (raw) => (typeof raw === 'string' ? { ok: true, ...JSON.parse(raw) } : { ok: false, ...JSON.parse(raw.textResultForLlm) });

let loads = 0;

export async function loadExtension({ tools = [], env = {}, dataDir = tempDataDir() } = {}) {
  const load = ++loads;
  const host = createFakeSession({ tools, sessionId: `unit-session-${load}` });
  let registered;
  queueSession((config) => {
    registered = new Map(config.tools.map((t) => [t.name, t]));
    return host.session;
  });
  await withEnv({ CODEMODE_DATA_DIR: dataDir, ...env }, () => import(`${BUNDLE}?load=${load}`));
  let toolCalls = 0;
  const call = (name, args, invocation = {}) =>
    registered.get(name).handler(args, { sessionId: host.session.sessionId, toolCallId: `call-${++toolCalls}`, toolName: name, arguments: args, ...invocation });
  return {
    host,
    dataDir,
    call,
    runCode: async (code, invocation) => readRun(await call('run_code', { code }, invocation)),
    searchFunctions: (args, invocation) => call('search_functions', args, invocation),
    ledger: () => readJsonLines(path.join(dataDir, 'ledger.jsonl')),
  };
}
