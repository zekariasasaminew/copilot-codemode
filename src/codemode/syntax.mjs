// TypeScript and JavaScript syntax as it appears in the sandbox and in the declarations
// shown to the model.
// Words that cannot name a namespace or function as they are: JavaScript's reserved words and
// literals, and `then`, which would make a namespace look like a promise.
const RESERVED = new Set(['then', 'null', 'true', 'false', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new', 'return', 'super', 'switch', 'this', 'throw', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'let', 'static', 'enum', 'await', 'implements', 'package', 'protected', 'interface', 'private', 'public']);
const SAFE_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export const ident = (s) => {
  let id = String(s).replace(/[^A-Za-z0-9_$]/g, '_');
  if (/^[0-9]/.test(id)) id = `_${id}`;
  return RESERVED.has(id) ? `${id}_` : id;
};

export const isSafeKey = (k) => SAFE_KEY.test(k);

export const propertyKey = (k) => (isSafeKey(k) ? k : JSON.stringify(k));

export const arrayType = (inner) => (/[|&]/.test(inner) ? `(${inner})[]` : `${inner}[]`);
