import { appendFileSync } from 'node:fs';

export const createLog =
  (file) =>
  (...parts) =>
    appendFileSync(file, `${new Date().toISOString()} ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`);
