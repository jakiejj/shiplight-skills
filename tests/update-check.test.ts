/**
 * The CLI version gate must not advise a partner build to move to a public version, and
 * must not reach the public registry for one (private spec "Bun for users", B012d). A
 * partner build is a `<next patch>-partner.<n>` prerelease shipped under the `partner`
 * dist-tag; the owner delivers each one, so the gate stays silent and skips the public
 * `latest` lookup (`npm view` / `bun info`) entirely for such a build.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const references = path.join(root, 'shiplight/references');
const updateCheckPath = path.join(references, '_shared/update-check.md');
const updateCheck = readFileSync(updateCheckPath, 'utf8');
const updatePath = path.join(references, 'update.md');
const update = readFileSync(updatePath, 'utf8');

describe('B012d: partner builds get no public-version advice', () => {
  it('the version gate detects a -partner.<n> build and skips the public latest lookup', () => {
    // The marker is the prerelease segment, matched case-insensitively on the installed
    // version, so a `0.1.47-partner.3` is recognised before any registry query.
    assert.match(updateCheck, /-partner\.<n>|-partner\./, 'names the partner prerelease marker');
    // The public latest lookup — `npm view` / `bun info` — is skipped for a partner build.
    assert.match(
      updateCheck,
      /partner[\s\S]*?(?:skip|do not run|don't run|without)[\s\S]*?(?:npm view|bun info|public registry|latest)/i,
      'states the public latest lookup is skipped for a partner build',
    );
  });

  it('the gate does not tell a partner build to move to a public version', () => {
    // The partner clause must say the build is delivered deliberately / needs no upgrade,
    // not that it should be upgraded.
    const partnerSection = updateCheck.slice(updateCheck.search(/partner/i));
    assert.ok(partnerSection.length > 0, 'the file mentions the partner build');
    assert.match(
      partnerSection,
      /\b(?:continue|silent|no upgrade|delivered|ships? each|owner ships)\b/i,
      'the partner clause stays silent / offers no upgrade',
    );
  });

  it('update.md (the explicit refresh) also leaves a partner build alone', () => {
    // The user-requested `update` must not re-point a partner build at a public version.
    assert.match(
      update,
      /partner[\s\S]*?(?:skip|leave|delivered|do not|don't)/i,
      'update.md handles the partner build',
    );
  });
});
