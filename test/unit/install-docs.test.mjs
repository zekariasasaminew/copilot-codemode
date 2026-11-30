import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import pkg from '../../package.json' with { type: 'json' };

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
});
