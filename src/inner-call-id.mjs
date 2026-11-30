// The tool call id code mode gives each call a script makes: <run_code call id>/<n>. Runtimes
// before that gave every such call the id direct-<tool>. Shared by the code-mode extension,
// which assigns the ids, and the guide, which skips those calls.
const SEPARATOR = '/';
const LEGACY_PREFIX = 'direct-';

export const innerCallId = (callId, n) => `${callId}${SEPARATOR}${n}`;

export const isInnerCallId = (toolCallId) => toolCallId.includes(SEPARATOR) || toolCallId.startsWith(LEGACY_PREFIX);
