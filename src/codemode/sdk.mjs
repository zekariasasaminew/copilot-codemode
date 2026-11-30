// The Copilot SDK's extension entry point, which the CLI provides at run time. Tried in order.
export const SDK_SPECIFIERS = ['@microsoft/copilot-sdk/extension', '@github/copilot-sdk/extension'];

export async function importSdk() {
  try {
    return await import(SDK_SPECIFIERS[0]);
  } catch {
    return import(SDK_SPECIFIERS[1]);
  }
}
