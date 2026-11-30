// Runs one prompt through an SDK host, the way the GitHub Copilot app embeds the runtime: a
// CopilotClient spawns the installed CLI and answers every permission prompt with
// `decide(request)`, so a test can approve or reject calls without --allow-all-tools. The
// SDK ships inside the CLI package, next to its index.js.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LOADER, summarize } from './runner.mjs';

// The installed CLI package folder, or COPILOT_CLI_DIR when set.
function findCliDir() {
  if (process.env.COPILOT_CLI_DIR) return process.env.COPILOT_CLI_DIR;
  const version = execFileSync(process.execPath, [LOADER, '--version'], { encoding: 'utf8' }).match(/\d+\.\d+\.\d+(?:-\d+)?/)[0];
  const roots = [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'copilot', 'pkg'), path.join(os.homedir(), '.copilot', 'pkg')].filter(Boolean);
  const dir = roots.map((root) => path.join(root, `${process.platform}-${process.arch}`, version)).find(existsSync);
  if (!dir) throw new Error(`Copilot CLI ${version} package not found under ${roots.join(' or ')}; set COPILOT_CLI_DIR.`);
  return dir;
}

export async function runSdkHost({ home, cwd, prompt, model, env = {}, decide, timeoutMs = 300_000 }) {
  const cliDir = findCliDir();
  const { CopilotClient, RuntimeConnection } = await import(pathToFileURL(path.join(cliDir, 'copilot-sdk', 'index.js')).href);
  const approvals = [];
  const events = [];
  const started = Date.now();
  const onRequest = async (request) => {
    const decision = decide(request);
    approvals.push({ kind: request.kind, toolName: request.toolName ?? null, toolCallId: request.toolCallId ?? null, decision });
    return { kind: decision };
  };
  const client = new CopilotClient({
    mode: 'coding-agent',
    useLoggedInUser: true,
    runtime: RuntimeConnection.forSpawnedStdio({ path: path.join(cliDir, 'index.js'), env: { ...process.env, COPILOT_HOME: home, ...env }, workingDirectory: cwd }),
  });
  try {
    const session = await client.createSession({ model, workingDirectory: cwd, extensions: { enabled: true }, permissions: { onRequest } });
    session.on((event) => events.push(event));
    await session.sendAndWait(prompt, timeoutMs);
  } finally {
    await client.stop();
  }
  return { code: 0, ms: Date.now() - started, stderr: '', events, approvals, ...summarize(events, null) };
}
