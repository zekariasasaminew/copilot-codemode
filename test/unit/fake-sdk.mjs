// Stand-in for the Copilot SDK's extension entry point in unit tests. harness.mjs maps the
// SDK specifiers here and queues one fake session before each load of the bundle.
const pending = [];

export const queueSession = (join) => pending.push(join);

// Drops sessions no bundle joined, after a bundle failed to load.
export const clearSessions = () => pending.splice(0);

export async function joinSession(config = {}) {
  const join = pending.shift();
  if (!join) throw new Error('fake SDK: joinSession called with no session queued');
  return join(config);
}
