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
import { SDK_SPECIFIERS } from '../../src/codemode/sdk.mjs';
import { queueSession } from './fake-sdk.mjs';

const FAKE_SDK = new URL('./fake-sdk.mjs', import.meta.url).href;
registerHooks({
  resolve: (specifier, context, next) => (SDK_SPECIFIERS.includes(specifier) ? { url: FAKE_SDK, shortCircuit: true } : next(specifier, context)),
});

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUNDLE = pathToFileURL(path.join(ROOT, BUNDLES.codemode.outfile)).href;

const tempDirs = [];
process.on('exit', () => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function tempDataDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codemode-unit-'));
  tempDirs.push(dir);
  return dir;
}

export const success = (value) => ({ resultType: 'success', textResultForLlm: typeof value === 'string' ? value : JSON.stringify(value) });
export const denied = (reason) => ({ resultType: 'denied', textResultForLlm: reason, error: reason });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A tool the fake session offers. With `server` it is an MCP tool named `<server>-<name>`,
// otherwise a built-in. `run(args)` returns its result after `delayMs`.
export const tool = ({ server, name, run = () => success(null), description = '', schema = { type: 'object' }, delayMs = 0 }) => {
  const fullName = server ? `${server}-${name}` : name;
  return { fullName, metadata: { name: fullName, mcpServerName: server, mcpToolName: server ? name : undefined, description, input_schema: schema }, run, delayMs };
};

// The session object the extension sees, plus `calls`: every execute request it made, with
// the time it started.
function createFakeSession({ tools, sessionId }) {
  const byName = new Map(tools.map((t) => [t.fullName, t]));
  const calls = [];
  async function execute(request) {
    calls.push({ ...request, startedAt: Date.now() });
    const t = byName.get(request.name);
    await sleep(t.delayMs);
    return t.run(request.arguments);
  }
  const session = { sessionId, rpc: { tools: { getCurrentMetadata: async () => ({ tools: tools.map((t) => t.metadata) }), execute } } };
  return { session, calls };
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
let loading = Promise.resolve();
const oneAtATime = (load) => {
  const next = loading.then(load);
  loading = next.catch(() => {});
  return next;
};

// `env` sets CODEMODE_* variables for this load.
export async function loadExtension({ tools = [], env = {} } = {}) {
  const load = ++loads;
  const dataDir = tempDataDir();
  const host = createFakeSession({ tools, sessionId: `unit-session-${load}` });
  let handlers;
  await oneAtATime(() => {
    queueSession((config) => {
      handlers = new Map(config.tools.map((t) => [t.name, t.handler]));
      return host.session;
    });
    return withEnv(() => import(`${BUNDLE}?load=${load}`), { vars: { ...env, CODEMODE_DATA_DIR: dataDir } });
  });
  let toolCalls = 0;
  const call = (name, args, invocation) =>
    handlers.get(name)(args, { sessionId: host.session.sessionId, toolCallId: `call-${++toolCalls}`, toolName: name, arguments: args, ...invocation });
  const files = readConfig({ CODEMODE_DATA_DIR: dataDir }).files;
  return {
    calls: host.calls,
    callsStartedAfter: (time) => host.calls.filter((c) => c.startedAt > time),
    // `signal` is passed as the invocation's abort signal.
    runCode: async (code, { signal } = {}) => readRun(await call('run_code', { code }, { signal })),
    searchFunctions: (args) => call('search_functions', args),
    ledger: () => readJsonLines(files.ledger),
    extensionLog: () => (existsSync(files.log) ? readFileSync(files.log, 'utf8') : ''),
  };
}
