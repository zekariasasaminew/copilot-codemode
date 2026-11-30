// TypeScript declarations for search_functions, built from each tool's JSON schema and
// the return shapes learned so far.
import { qualifiedName } from './catalog.mjs';
import { arrayType, propertyKey } from './syntax.mjs';
import { oneLine } from './text.mjs';

const DEFAULT_LIMIT = 6;
const MAX_LIMIT = 20;
const DESCRIPTION_CHARS = 400;
const PARAM_NOTE_CHARS = 300;

function objectType(schema, depth) {
  const props = schema.properties ?? {};
  const keys = Object.keys(props);
  if (!keys.length) return 'Record<string, unknown>';
  const required = new Set(schema.required ?? []);
  const pad = '  '.repeat(depth);
  const lines = keys.map((k) => {
    const p = props[k] ?? {};
    const notes = [p.description && oneLine(p.description, PARAM_NOTE_CHARS), p.default !== undefined && `default ${JSON.stringify(p.default)}`].filter(Boolean).join('; ');
    return `${notes ? `${pad}/** ${notes} */\n` : ''}${pad}${propertyKey(k)}${required.has(k) ? '' : '?'}: ${tsType(p, depth + 1)};`;
  });
  return `{\n${lines.join('\n')}\n${'  '.repeat(depth - 1)}}`;
}

function tsType(schema, depth) {
  if (!schema || typeof schema !== 'object') return 'unknown';
  if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(' | ');
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  const union = schema.anyOf ?? schema.oneOf;
  if (union) return union.map((s) => tsType(s, depth)).join(' | ');
  if (Array.isArray(schema.type)) return schema.type.map((t) => tsType({ ...schema, type: t }, depth)).join(' | ');
  switch (schema.type) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array':
      return arrayType(tsType(schema.items, depth));
    default:
      return objectType(schema, depth);
  }
}

function declaration(f, learned) {
  const returns = learned.returns ?? 'unknown';
  const observed = learned.returns !== undefined || learned.byMethod.length > 0;
  const notes = [
    f.renamed && `Copilot tool ${f.name}, renamed to avoid a name clash.`,
    observed && 'Return shape observed in earlier results, not declared by the tool.',
    ...learned.byMethod.map(({ method, shape }) => `returns when method=${method}: ${shape}`),
    !observed && 'Return shape not learned yet: inspect a small sample first.',
  ].filter(Boolean);
  const doc = [oneLine(f.description, DESCRIPTION_CHARS), ...notes].map((line) => ` * ${line}`).join('\n');
  return `/**\n${doc}\n */\n${qualifiedName(f)}(input: ${tsType(f.schema, 1)}): Promise<${returns}>;`;
}

const words = (s) =>
  String(s ?? '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1);

// Each namespace with its function count, and its server when the name differs from it.
function namespaceHeader(fns) {
  const namespaces = new Map();
  for (const f of fns) namespaces.set(f.ns, { count: (namespaces.get(f.ns)?.count ?? 0) + 1, server: f.server });
  const label = ([ns, { count, server }]) => (server && server !== ns ? `${ns} (${count}, server "${server}")` : `${ns} (${count})`);
  return `// Namespaces: ${[...namespaces].map(label).join(', ')}`;
}

// Name matches count most, then description, then parameter names.
function relevance(f, queryWords) {
  const name = new Set(words(`${f.ns} ${f.fn}`));
  const desc = new Set(words(f.description));
  const params = new Set(words(Object.keys(f.schema?.properties ?? {}).join(' ')));
  return queryWords.reduce((s, w) => s + (name.has(w) ? 3 : 0) + (desc.has(w) ? 1 : 0) + (params.has(w) ? 0.5 : 0), 0);
}

export function searchFunctions(catalogFns, shapes, { query = '', limit = DEFAULT_LIMIT } = {}) {
  const fns = [...catalogFns.values()];
  const header = namespaceHeader(fns);
  const q = words(query);
  if (!q.length) return `${header}\n// Pass a query such as "list pull requests" to get signatures.`;
  const matches = fns
    .map((f) => ({ f, score: relevance(f, q) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT));
  if (!matches.length) return `${header}\n// No match for "${query}". Try other words.`;
  return `${header}\n\n${matches.map(({ f }) => declaration(f, shapes.of(qualifiedName(f)))).join('\n\n')}`;
}
