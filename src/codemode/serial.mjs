// Calls `fn` one at a time, in call order, whatever each call's outcome.
export function serialize(fn) {
  let queue = Promise.resolve();
  return (...args) => {
    const next = queue.then(() => fn(...args));
    queue = next.catch(() => {});
    return next;
  };
}
