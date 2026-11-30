// Return shapes learned from earlier results, kept in one JSON file across sessions and shown
// to the model by search_functions. Tool output must not reach a later session through them,
// so a shape keeps only short identifier keys: an object keyed by anything else (labels,
// paths, user names) is described as a Record. A function's shape is stored under `ns.fn`, or
// under `ns.fn#<method>` when its schema lists that `method` value in an enum.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { arrayType, isSafeKey } from './syntax.mjs';

const MAX_SHAPE_KEYS = 24;
const MAX_SHAPE_DEPTH = 2;
const MAX_KEY_CHARS = 40;
const MAX_METHODS_PER_FUNCTION = 20;
const FUNCTION_KEY = /^[\w$]+\.[\w$]+$/;
const METHOD_NAME = /^[\w.:/-]{1,40}$/;
// Stored shape text may hold only identifiers, the type names shapeOf writes and its
// punctuation. shapeOf never writes two words with only spaces between them, so prose is
// rejected.
const SHAPE_TEXT = /^[\w$ {}[\]();:|,<>…]*$/;
const PROSE = /[\w$] +[\w$]/;

const isShapeKey = (k) => k.length <= MAX_KEY_CHARS && isSafeKey(k);

const isShapeText = (text) =>
  typeof text === 'string' && SHAPE_TEXT.test(text) && !PROSE.test(text) && text.split(/[^\w$]+/).every((word) => word.length <= MAX_KEY_CHARS);

const functionOfKey = (key) => key.split('#')[0];
const methodOfKey = (key) => key.split('#')[1];

const isStoredKey = (key) => {
  const [fn, method, ...rest] = key.split('#');
  return !rest.length && FUNCTION_KEY.test(fn) && (method === undefined || METHOD_NAME.test(method));
};

const methodKeysOf = (shapes, fnKey) => Object.keys(shapes).filter((k) => functionOfKey(k) === fnKey && methodOfKey(k) !== undefined);

// A new method key fits while its function has fewer than MAX_METHODS_PER_FUNCTION of them.
const fits = (shapes, key) => key in shapes || methodOfKey(key) === undefined || methodKeysOf(shapes, functionOfKey(key)).length < MAX_METHODS_PER_FUNCTION;

export function shapeOf(v, depth = 0) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return v.length ? arrayType(shapeOf(v[0], depth)) : 'unknown[]';
  if (typeof v === 'object') return objectShape(v, depth);
  return typeof v;
}

function objectShape(v, depth) {
  if (depth >= MAX_SHAPE_DEPTH) return 'object';
  const keys = Object.keys(v);
  if (!keys.every(isShapeKey)) return `Record<string, ${keys.length ? shapeOf(v[keys[0]], depth + 1) : 'unknown'}>`;
  const parts = keys.slice(0, MAX_SHAPE_KEYS).map((k) => `${k}: ${shapeOf(v[k], depth + 1)}`);
  return `{ ${parts.join('; ')}${keys.length > MAX_SHAPE_KEYS ? '; …' : ''} }`;
}

// The `method` argument a shape is keyed by: only a value the tool's schema lists in an enum.
export function shapeMethod(schema, args) {
  const method = args?.method;
  const listed = schema?.properties?.method?.enum;
  return typeof method === 'string' && Array.isArray(listed) && listed.includes(method) && METHOD_NAME.test(method) ? method : undefined;
}

// The stored entries that pass today's rules, so entries written by older versions are
// cleaned up too.
function keepValid(stored) {
  const kept = {};
  for (const [key, shape] of Object.entries(stored ?? {})) {
    if (isStoredKey(key) && isShapeText(shape) && fits(kept, key)) kept[key] = shape;
  }
  return kept;
}

function loadShapes(file, log) {
  if (!existsSync(file)) return {};
  try {
    return keepValid(JSON.parse(readFileSync(file, 'utf8')));
  } catch (err) {
    log('shapes unreadable, starting empty', err.message);
    return {};
  }
}

// Writes a temp file and renames it over the old one, so a reader in another Copilot process
// never sees a half-written file. A failed write only loses the update.
function saveShapes(file, shapes, log) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(shapes, null, 1));
    renameSync(temp, file);
  } catch (err) {
    log('shapes not saved', err.message);
  }
}

export function createShapeStore({ file, log }) {
  const shapes = loadShapes(file, log);

  // `method` is the value from shapeMethod(), or undefined.
  function learn(fnKey, method, value) {
    if (value === undefined || typeof value === 'string') return;
    const key = method === undefined ? fnKey : `${fnKey}#${method}`;
    const shape = shapeOf(value);
    if (shapes[key] === shape || !fits(shapes, key)) return;
    shapes[key] = shape;
    saveShapes(file, shapes, log);
  }

  function of(fnKey) {
    return {
      returns: shapes[fnKey],
      byMethod: methodKeysOf(shapes, fnKey).map((k) => ({ method: methodOfKey(k), shape: shapes[k] })),
    };
  }

  return { learn, of };
}