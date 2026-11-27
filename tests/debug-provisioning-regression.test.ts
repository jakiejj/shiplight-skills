/**
 * Keep the /shiplight debug agent workflow safe and actionable when native-device
 * preflight finds no eligible device. These contract checks guard the instructions
 * the agent actually follows; the separate Mac/device acceptance lane still has to
 * prove the agent can provision and retry against real tooling.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const debugPath = path.resolve(import.meta.dirname, '../shiplight/references/debug.md');
const debug = readFileSync(debugPath, 'utf8');
const readinessStart = debug.indexOf('## Native device readiness');
const readiness = debug.slice(readinessStart);

describe('/shiplight debug native-device workflow', () => {
  it('receives device_required before the UI and does not start the test', () => {
    assert.match(debug, /The CLI performs read-only preflight before opening its UI/);
    assert.match(readiness, /`debugger_preflight` with `device_required`, do not open the debugger UI or start\s+the test/);
    assert.match(readiness, /Do not start the test against an unverified\s+device/);
  });

  it('waits for explicit approval and stops after a decline or no answer', () => {
    assert.match(readiness, /Obtain the user's explicit\s+approval \*\*before\*\* making any of those changes/);
    assert.match(readiness, /`\/shiplight debug` itself is\s+not approval/);
    assert.match(readiness, /If the user declines or does not answer, stop setup and execution/);
    assert.ok(readiness.indexOf('If the user declines or does not answer') < readiness.indexOf('After approval, use the agent\'s existing tools'));
  });

  it('requires renewed approval when recovery expands the approved setup scope', () => {
    assert.match(readiness, /If recovery needs setup changes outside the approved scope, ask for fresh approval\s+before making them/);
  });

  it('covers provisioning recovery, readiness validation, and exact-device retry', () => {
    assert.match(readiness, /For a recoverable provisioning failure, diagnose it and attempt\s+recovery using only changes already approved/);
    assert.match(readiness, /Discover the resulting device again and verify that it is ready and authorized/);
    assert.match(readiness, /Retry `npx shiplight debug <file> --device <serial-or-UDID>` with that exact device/);
    assert.match(readiness, /If recovery needs a user action or remains blocked, report the\s+specific blocker and ask for that action/);
  });
});
