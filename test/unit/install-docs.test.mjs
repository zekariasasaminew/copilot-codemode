import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import marketplace from '../../.github/plugin/marketplace.json' with { type: 'json' };
import pkg from '../../package.json' with { type: 'json' };
import plugin from '../../plugin.json' with { type: 'json' };

// The marketplace source the docs tell users to add: this repository at the current release tag.
const INSTALL_REF = `${pkg.repository.replace(/^github:/, '')}#v${pkg.version}`;
const README = new URL('../../README.md', import.meta.url);
const SETUP_SKILL = new URL('../../skills/codemode-setup/SKILL.md', import.meta.url);

describe('install docs', () => {
  it('should install the current release in the README', () => {
    assert.ok(readFileSync(README, 'utf8').includes(INSTALL_REF), `README.md should contain ${INSTALL_REF}`);
  });

  it('should install the current release in the codemode-setup skill', () => {
    assert.ok(readFileSync(SETUP_SKILL, 'utf8').includes(INSTALL_REF), `SKILL.md should contain ${INSTALL_REF}`);
  });

  it('should give the plugin and its marketplace listing the package version', () => {
    const versions = { plugin: plugin.version, marketplace: marketplace.metadata.version, listing: marketplace.plugins[0].version };

    assert.deepEqual(versions, { plugin: pkg.version, marketplace: pkg.version, listing: pkg.version });
  });
});
