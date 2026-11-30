import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { arrayType, propertyKey } from './syntax.mjs';

const MAX_SHAPE_KEYS = 24;
const MAX_SHAPE_DEPTH = 2;

export function shapeOf(v, depth = 0) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return v.length ? arrayType(shapeOf(v[0], depth)) : 'unknown[]';
  if (typeof v === 'object') {
    if (depth >= MAX_SHAPE_DEPTH) return 'object';
    const keys = Object.keys(v);
    const parts = keys.slice(0, MAX_SHAPE_KEYS).map((k) => `${propertyKey(k)}: ${shapeOf(v[k], depth + 1)}`);
    return `{ ${parts.join('; ')}${keys.length > MAX_SHAPE_KEYS ? '; …' : ''} }`;
  }
  return typeof v;
}

// Return shapes learned from earlier results, kept in one JSON file across sessions. A
// function's shape is stored under `ns.fn`, or under `ns.fn#<method>` when the call passed
// a string `method` argument.
export function createShapeStore(file) {
  const shapes = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};

  function learn(fnKey, args, value) {
    if (value === undefined || typeof value === 'string') return;
    const key = `${fnKey}${typeof args?.method === 'string' ? `#${args.method}` : ''}`;
    const shape = shapeOf(value);
    if (shapes[key] === shape) return;
    shapes[key] = shape;
    writeFileSync(file, JSON.stringify(shapes, null, 1));
  }

  function of(fnKey) {
    return {
      returns: shapes[fnKey],
      byMethod: Object.entries(shapes)
        .filter(([k]) => k.startsWith(`${fnKey}#`))
        .map(([k, shape]) => ({ method: k.split('#')[1], shape })),
    };
  }

  return { learn, of };
}
