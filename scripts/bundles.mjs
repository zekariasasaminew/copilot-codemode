// Each extension's source entry and the single-file bundle the plugin ships.
export const BUNDLES = {
  codemode: { entry: 'src/codemode/index.mjs', outfile: 'extensions/codemode/extension.mjs' },
  guide: { entry: 'src/guide.mjs', outfile: 'extensions/codemode-guide/extension.mjs' },
};
