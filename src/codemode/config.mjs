import os from 'node:os';
import path from 'node:path';

// The extension's data files and limits; some limits can be overridden from the environment.
export function readConfig(env) {
  const dataDir = env.CODEMODE_DATA_DIR || path.join(env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'codemode');
  return {
    dataDir,
    files: {
      shapes: path.join(dataDir, 'shapes.json'),
      ledger: path.join(dataDir, 'ledger.jsonl'),
      log: path.join(dataDir, 'extension.log'),
    },
    limits: {
      wallMs: Number(env.CODEMODE_WALL_MS) || 180_000,
      callTimeoutMs: Number(env.CODEMODE_CALL_TIMEOUT_MS) || 120_000,
      maxCalls: Number(env.CODEMODE_MAX_CALLS) || 300,
      concurrency: 8,
      returnChars: Number(env.CODEMODE_RETURN_CHARS) || 24_000,
      logChars: 4_000,
      carryChars: 2_000_000,
      memoryBytes: (Number(env.CODEMODE_MEMORY_MB) || 256) * 2 ** 20,
      stackBytes: 2 ** 20,
    },
  };
}
