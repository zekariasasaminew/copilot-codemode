// Names a run_code script finds in its global scope: QuickJS's own globals and the ones
// run_code adds. Names starting with HELPER_PREFIX belong to run_code's own helpers.
const RUN_CODE_GLOBALS = ['state', '$last', 'console', 'callTool'];
const HELPER_PREFIX = '__';
const QUICKJS_GLOBALS = [
  ...['AggregateError', 'Array', 'ArrayBuffer', 'BigInt', 'BigInt64Array', 'BigUint64Array', 'Boolean', 'DataView', 'Date', 'Error', 'EvalError', 'FinalizationRegistry'],
  ...['Float16Array', 'Float32Array', 'Float64Array', 'Function', 'Infinity', 'Int16Array', 'Int32Array', 'Int8Array', 'InternalError', 'Iterator', 'JSON', 'Map', 'Math'],
  ...['NaN', 'Number', 'Object', 'Promise', 'Proxy', 'RangeError', 'ReferenceError', 'Reflect', 'RegExp', 'Set', 'SharedArrayBuffer', 'String', 'Symbol', 'SyntaxError'],
  ...['TypeError', 'URIError', 'Uint16Array', 'Uint32Array', 'Uint8Array', 'Uint8ClampedArray', 'WeakMap', 'WeakRef', 'WeakSet', 'decodeURI', 'decodeURIComponent'],
  ...['encodeURI', 'encodeURIComponent', 'escape', 'eval', 'globalThis', 'isFinite', 'isNaN', 'parseFloat', 'parseInt', 'undefined', 'unescape'],
];
const SANDBOX_GLOBALS = new Set([...RUN_CODE_GLOBALS, ...QUICKJS_GLOBALS]);

export const isSandboxName = (name) => SANDBOX_GLOBALS.has(name) || name.startsWith(HELPER_PREFIX);
