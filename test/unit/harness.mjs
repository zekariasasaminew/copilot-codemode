// Loads the shipped bundle (extensions/codemode/extension.mjs) in this process under a
// scriptable fake Copilot session, so tests drive run_code and search_functions without the
// real CLI. Each load is a fresh module instance with its own temp data folder.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BUNDLES } from '../../scripts/bundles.mjs';
import { readConfig } from '../../src/codemode/config.mjs';
import { serialize } from '../../src/codemode/serial.mjs';
import { SDK_SPECIFIERS } from '../../src/codemode/sdk.mjs';
import { sleep } from '../../src/codemode/timing.mjs';
import { clearSessions, queueSession } from './fake-sdk.mjs';

const FAKE_SDK = new URL('./fake-sdk.mjs', import.meta.url).href;
registerHooks({
  resolve: (specifier, context, next) => (SDK_SPECIFIERS.includes(specifier) ? { url: FAKE_SDK, shortCircuit: true } : next(specifier, context)),
});

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const tempDirs = [];
process.on('exit', () => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

export function tempDataDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codemode-unit-'));
  tempDirs.push(dir);
  return dir;
}

// The data files of an extension loaded with dataDir.
export const dataFiles = (dataDir) => readConfig({ CODEMODE_DATA_DIR: dataDir }).files;

export const success = (value) => ({ resultType: 'success', textResultForLlm: typeof value === 'string' ? value : JSON.stringify(value) });
export const denied = (reason) => ({ resultType: 'denied', textResultForLlm: reason, error: reason });

export { sleep };

// A tool the fake session offers. With `server` it is an MCP tool named `<server>-<name>`,
// otherwise a built-in. `run(args)` returns its result after `delayMs`.
export const tool = ({ server, name, run = () => success(null), description = '', schema = { type: 'object' }, delayMs = 0 }) => {
  const fullName = server ? `${server}-${name}` : name;
  return { fullName, metadata: { name: fullName, mcpServerName: server, mcpToolName: server ? name : undefined, description, input_schema: schema }, run, delayMs };
};

// The session object the extension sees, plus `calls`: every execute request it made, with
// the time it started, and `emit`, which delivers a session event to the extension's
// listeners and adds it to the history getEvents() returns. `metadataDelayMs` delays each
// read of the tool list; `history` holds events from before the extension joined.
function createFakeSession({ tools, sessionId, metadataDelayMs, history }) {
  const byName = new Map(tools.map((t) => [t.fullName, t]));
  const calls = [];
  async function execute(request) {
    calls.push({ ...request, startedAt: Date.now() });
    const t = byName.get(request.name);
    await sleep(t.delayMs);
    return t.run(request.arguments);
  }
  async function getCurrentMetadata() {
    await sleep(metadataDelayMs);
    return { tools: tools.map((t) => t.metadata) };
  }
  const listeners = [];
  const on = (type, handler) => {
    const listener = { type, handler };
    listeners.push(listener);
    return () => listeners.splice(listeners.indexOf(listener), 1);
  };
  const events = [...history];
  const emit = (event) => {
    events.push(event);
    listeners.filter((l) => l.type === event.type).forEach((l) => l.handler(event));
  };
  const getEvents = async () => [...events];
  const session = { sessionId, rpc: { tools: { getCurrentMetadata, execute } }, on, getEvents };
  return { session, calls, emit };
}

// Runs `load` with the given variables set, and no other CODEMODE_* variable from the
// developer's shell.
async function withEnv(load, { vars }) {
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
// Loads run one at a time: each sets process.env and queues its fake session for the import.
const oneAtATime = serialize((load) => load());

// Imports a fresh copy of one shipped bundle under a fake session. `env` sets CODEMODE_*
// variables for this load.
async function loadBundle(outfile, { tools, env, metadataDelayMs, history = [], dataDir = tempDataDir() }) {
  const load = ++loads;
  const host = createFakeSession({ tools, sessionId: `unit-session-${load}`, metadataDelayMs, history });
  let joined;
  await oneAtATime(async () => {
    queueSession((config) => {
      joined = config;
      return host.session;
    });
    try {
      await withEnv(() => import(`${pathToFileURL(path.join(ROOT, outfile)).href}?load=${load}`), { vars: { ...env, CODEMODE_DATA_DIR: dataDir } });
    } finally {
      clearSessions();
    }
  });
  return { host, joined, dataDir };
}

export async function loadExtension({ tools = [], env = {}, metadataDelayMs = 0, history = [], dataDir } = {}) {
  const loaded = await loadBundle(BUNDLES.codemode.outfile, { tools, env, metadataDelayMs, history, dataDir });
  const { host, joined } = loaded;
  const handlers = new Map(joined.tools.map((t) => [t.name, t.handler]));
  let toolCalls = 0;
  // Each call gets the id call-<n>; `signal` and `agentId` are passed in the invocation.
  const call = (name, { args, signal, agentId }) =>
    handlers.get(name)(args, { sessionId: host.session.sessionId, toolCallId: `call-${++toolCalls}`, toolName: name, arguments: args, signal, agentId });
  const files = dataFiles(loaded.dataDir);
  return {
    dataDir: loaded.dataDir,
    files,
    calls: host.calls,
    callsStartedAfter: (time) => host.calls.filter((c) => c.startedAt > time),
    emit: host.emit,
    runCode: async (code, { signal, agentId } = {}) => readRun(await call('run_code', { args: { code }, signal, agentId })),
    searchFunctions: (args, { agentId } = {}) => call('search_functions', { args, agentId }),
    ledger: () => readJsonLines(files.ledger),
    extensionLog: () => (existsSync(files.log) ? readFileSync(files.log, 'utf8') : ''),
  };
}

// The guide bundle: `preToolUse(input)` runs its hook; `guideEvents()` reads its log.
export async function loadGuide({ tools = [] } = {}) {
  const { host, joined, dataDir } = await loadBundle(BUNDLES.guide.outfile, { tools, env: {}, metadataDelayMs: 0 });
  return {
    preToolUse: (input) => joined.hooks.onPreToolUse({ sessionId: host.session.sessionId, ...input }),
    guideEvents: () => readJsonLines(path.join(dataDir, 'guide.jsonl')),
  };
}