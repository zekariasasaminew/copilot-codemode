// Bundles each extension (and QuickJS WASM) into a single file, so the plugin needs no npm install.
import { build } from 'esbuild';
import { BUNDLES } from './bundles.mjs';

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['@github/copilot-sdk', '@github/copilot-sdk/*', '@microsoft/copilot-sdk', '@microsoft/copilot-sdk/*'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'info',
};

for (const { entry, outfile } of Object.values(BUNDLES)) await build({ ...common, entryPoints: [entry], outfile });
