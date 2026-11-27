import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readRunnerOutput, RUNNER } from './harness/agent-verification';
import { runtimeOnPath } from './harness/runtime';

test('the runner keeps observed costs for failed retries and unknown cost for a fallback', { skip: process.platform === 'win32' }, (context) => {
  const node = runtimeOnPath('node');
  assert.ok(node);
  const project = mkdtempSync(path.join(os.tmpdir(), 'agent-verification-attempts-'));
  context.after(() => rmSync(project, { recursive: true, force: true }));
  const claude = path.join(project, 'claude');
  const codex = path.join(project, 'codex');
  for (const engine of ['claude', 'codex'] as const) {
    writeFileSync(path.join(project, engine), `#!/bin/sh\nexec "$FIXTURE_NODE" ./engine.cjs ${engine}\n`, { mode: 0o700 });
  }
  writeFileSync(path.join(project, 'case.md'), '# fixture\n');
  writeFileSync(path.join(project, 'engine.cjs'), `
    const { existsSync, writeFileSync } = require('node:fs');
    if (process.argv[2] === 'claude') {
      const cost = existsSync('retried') ? 0 : 0.125;
      writeFileSync('retried', '');
      console.log(JSON.stringify({ type: 'result', total_cost_usd: cost, result: 'private report text' }));
      process.exitCode = 1;
    } else {
      writeFileSync(process.env.AGENT_VERIFICATION_REPORT_PATH, 'Status: PASS\\n');
    }
  `);
  const result = spawnSync(node, [RUNNER, '--target', 'local', '--case', 'case.md',
    '--engine', `${claude},${codex}`, '--engine-retries', '1'], {
    cwd: project, env: { PATH: '/usr/bin:/bin', FIXTURE_NODE: node }, encoding: 'utf8', timeout: 5_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);

  const summary = readRunnerOutput(project, 'summary');
  assert.equal(summary.results[0].status, 'PASS');
  assert.equal(summary.results[0].attempts, 3);
  assert.ok(summary.attemptJournal);
  const journal = JSON.parse(readFileSync(path.resolve(project, summary.attemptJournal), 'utf8'));
  const caseId = summary.results[0].id;
  assert.deepEqual(journal, { schemaVersion: 1, attempts: [
    { caseId, attempt: 1, engine: 'claude', status: 'ENGINE_FAILED', costUsd: 0.125 },
    { caseId, attempt: 2, engine: 'claude', status: 'ENGINE_FAILED', costUsd: 0 },
    { caseId, attempt: 3, engine: 'codex', status: 'PASS', costUsd: null },
  ] });
});
