// Return shapes learned from earlier results, kept in one JSON file across sessions and shown
// to the model by search_functions. A shape keeps only identifier keys of up to 40
// characters: an object with any other key (a label with a space, a path, an e-mail address)
// is described as a Record, so that text is not stored. A function's shape is stored under
// `ns.fn`, or under `ns.fn#<method>` when its schema lists that `method` value in an enum.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { qualifiedName } from './catalog.mjs';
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

export function shapeOf(v, depth = 0) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return v.length ? arrayType(shapeOf(v[0], depth)) : 'unknown[]';
  if (typeof v === 'object') return objectShape(v, depth);
  return typeof v;
}

function objectShape(v, depth) {
  if (depth >= MAX_SHAPE_DEPTH) return 'object';
  const keys = Object.keys(v);
  if (!keys.every(isShapeKey)) return `Record<string, ${shapeOf(v[keys[0]], depth + 1)}>`;
  const parts = keys.slice(0, MAX_SHAPE_KEYS).map((k) => `${k}: ${shapeOf(v[k], depth + 1)}`);
  return `{ ${parts.join('; ')}${keys.length > MAX_SHAPE_KEYS ? '; …' : ''} }`;
}

// The `method` argument a shape is keyed by: only a value the tool's schema lists in an enum.
function shapeMethod(schema, method) {
  const listed = schema?.properties?.method?.enum;
  return typeof method === 'string' && Array.isArray(listed) && listed.includes(method) && METHOD_NAME.test(method) ? method : undefined;
}

// The stored entries that pass the rules that need no schema, at most
// MAX_METHODS_PER_FUNCTION method keys per function. Method keys are checked against the
// tool's schema when learned and when shown.
function keepValid(stored) {
  const kept = {};
  for (const [key, shape] of Object.entries(stored ?? {})) {
    const fits = methodOfKey(key) === undefined || methodKeysOf(kept, functionOfKey(key)).length < MAX_METHODS_PER_FUNCTION;
    if (isStoredKey(key) && isShapeText(shape) && fits) kept[key] = shape;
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

// `learn` and `of` take a catalog function, whose schema decides which method keys count.
// learn drops the function's method keys the schema no longer lists, so that keepValid's
// cap, which cannot see the schema, keeps the listed ones.
export function createShapeStore({ file, log }) {
  const shapes = loadShapes(file, log);
  const isListed = (f, key) => shapeMethod(f.schema, methodOfKey(key)) !== undefined;
  const listedMethodKeys = (f) => methodKeysOf(shapes, qualifiedName(f)).filter((k) => isListed(f, k));

  function learn(f, args, value) {
    if (value === undefined || typeof value === 'string') return;
    const method = shapeMethod(f.schema, args?.method);
    const key = method === undefined ? qualifiedName(f) : `${qualifiedName(f)}#${method}`;
    const shape = shapeOf(value);
    if (shapes[key] === shape) return;
    if (!(key in shapes) && method !== undefined && listedMethodKeys(f).length >= MAX_METHODS_PER_FUNCTION) return;
    for (const k of methodKeysOf(shapes, qualifiedName(f))) if (!isListed(f, k)) delete shapes[k];
    shapes[key] = shape;
    saveShapes(file, shapes, log);
  }

  function of(f) {
    return {
      returns: shapes[qualifiedName(f)],
      byMethod: listedMethodKeys(f).map((k) => ({ method: methodOfKey(k), shape: shapes[k] })),
    };
  }

  return { learn, of };
}
