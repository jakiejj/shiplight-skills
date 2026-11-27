/**
 * The agent-verification layout keeps its UI segments out of the project's own suite
 * (private spec "Bun for users", SC-B01: ordinary CI). The scaffold's root config scans
 * the whole project (`testDir: '.'`), so without a `testIgnore` it collects
 * `tests/agent/<feature>/ui/tests/*` too; those segments only run from their own `ui/`
 * project, with the storage state and `.runtime/` the runner prepares, and fail in the
 * root suite. A root run still transpiles them from the project root, so their paths
 * must be file-relative. Fails when the layout stops saying any of this.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const indexPath = path.resolve(import.meta.dirname, '../shiplight/references/create-agent-verification/index.md');
const index = readFileSync(indexPath, 'utf8');
const start = index.indexOf('**Layout');
const end = index.indexOf('Reuse UI across cases');
const layout = index.slice(start, end);

describe('agent-verification layout', () => {
  it('has a Layout paragraph', () => {
    assert.ok(start >= 0 && end > start, 'the Layout paragraph or the "Reuse UI across cases" line after it is missing');
  });

  it('keeps the embedded ui/ projects, and only those, out of the root suite, per project too', () => {
    assert.ok(
      layout.includes("testIgnore: ['**/tests/agent/**/ui/**']"),
      "the Layout paragraph must give testIgnore: ['**/tests/agent/**/ui/**'] (not all of tests/agent)",
    );
    assert.match(layout, /projects\[\]/, 'it must cover projects that set their own testIgnore');
    assert.match(layout, /except the `testIgnore` entries/, 'the "never touch the e2e suite" rule must name the exception');
  });

  it('asks for explicitly relative template: and call: paths in segments', () => {
    assert.match(layout, /`template:` path relative to\s+the file that names it/);
    assert.match(layout, /`call:` path\s+relative to the segment.s folder \(`ui\/tests\/`\)/);
  });

  it('checks the listing with Playwright, not a full shiplight test run', () => {
    assert.match(layout, /`bun run --bun playwright test --list`/);
    assert.doesNotMatch(layout, /shiplight test --list/);
  });
});
