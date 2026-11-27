import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { readRunnerOutput, RUNNER } from './harness/agent-verification';
import { runtimeOnPath } from './harness/runtime';

const unixTest = { skip: process.platform === 'win32', timeout: 10_000 };

function createFixture(context: TestContext) {
  const node = runtimeOnPath('node');
  assert.ok(node, 'Node.js must be on PATH for the agent verification runner fixture');
  const project = mkdtempSync(path.join(os.tmpdir(), 'agent-verification-timeout-'));
  context.after(() => rmSync(project, { recursive: true, force: true }));
  const engine = path.join(project, 'claude');
  writeFileSync(engine, '#!/bin/sh\nexec "$FIXTURE_NODE" ./engine.cjs "$@"\n', { mode: 0o700 });
  writeFileSync(path.join(project, 'case.md'), '# fixture\n');
  writeFileSync(path.join(project, 'engine.cjs'), `
    const { spawn } = require('node:child_process');
    const { appendFileSync, readdirSync, readFileSync, writeFileSync } = require('node:fs');
    const assert = require('node:assert/strict');
    const waitForInterrupt = process.env.FIXTURE_INTERRUPT === '1';
    if (waitForInterrupt) {
      const journal = readdirSync('agent-test-reports').find((file) => file.startsWith('agent-verification-attempts-'));
      assert.ok(journal);
      assert.deepEqual(JSON.parse(readFileSync('agent-test-reports/' + journal, 'utf8')).attempts, [
        { caseId: 'first', attempt: 1, engine: 'claude', status: 'ABORTED', costUsd: null },
      ]);
    }
    appendFileSync('engine-starts', process.env.AGENT_VERIFICATION_CASE_ID + '\\n');
    const worker = spawn(process.execPath, ['./worker.cjs'], {
      stdio: ['ignore', waitForInterrupt ? 'ignore' : 'inherit', 'ignore'],
    });
    worker.unref();
    writeFileSync(process.env.AGENT_VERIFICATION_REPORT_PATH, 'Status: PASS\\n');
    console.log(JSON.stringify({ type: 'result', total_cost_usd: 0 }));
    if (waitForInterrupt) setTimeout(() => {}, 7000);
  `);
  writeFileSync(path.join(project, 'worker.cjs'), `
    const { appendFileSync, existsSync, writeFileSync } = require('node:fs');
    for (const signal of ['SIGTERM', 'SIGHUP']) {
      process.on(signal, () => appendFileSync('heartbeat', '-' + signal + '-'));
    }
    writeFileSync('heartbeat', 'ready');
    const work = setInterval(() => {
      if (existsSync('heartbeat')) appendFileSync('heartbeat', '.');
      else clearInterval(work);
    }, 25);
    setTimeout(() => clearInterval(work), 7000).unref();
  `);
  return {
    node,
    project,
    heartbeat: path.join(project, 'heartbeat'),
    args: [RUNNER, '--target', 'local', '--engine', engine, '--engine-retries', '0'],
    env: { PATH: '/usr/bin:/bin', FIXTURE_NODE: node },
  };
}

test('a named engine timeout stops workers holding its stdout after the engine exits', unixTest, async (context) => {
  const fixture = createFixture(context);
  const run = spawnSync(fixture.node, [...fixture.args, '--case', 'case.md', '--timeout-minutes', '0.025'], {
    cwd: fixture.project, env: fixture.env,
    encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL',
  });
  assert.ifError(run.error);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  const { results } = readRunnerOutput(fixture.project, 'summary');
  assert.equal(results[0].status, 'TIMED_OUT');
  assert.equal(results[0].timing.costUsd, 0);

  const stoppedAt = readFileSync(fixture.heartbeat, 'utf8');
  assert.match(stoppedAt, /^ready\.+$/, 'the worker must have started and kept running');
  await delay(250);
  assert.equal(readFileSync(fixture.heartbeat, 'utf8'), stoppedAt, 'the timed-out worker must stop too');
});

for (const signal of ['SIGTERM', 'SIGHUP'] as const) {
  test(`a runner interrupted by ${signal} stops a stubborn worker without starting another case`, unixTest, async (context) => {
    const fixture = createFixture(context);
    const agentTests = path.join(fixture.project, 'tests', 'agent');
    mkdirSync(agentTests, { recursive: true });
    const cases = [{ id: 'first', case: 'case.md' }, { id: 'second', case: 'case.md' }];
    writeFileSync(path.join(agentTests, 'agent-test-suites.json'), JSON.stringify({ smoke: cases }));
    const run = spawn(fixture.node, [...fixture.args, '--suite', 'smoke'], {
      cwd: fixture.project, env: { ...fixture.env, FIXTURE_INTERRUPT: '1' }, stdio: 'ignore',
    });
    context.after(() => { if (run.exitCode === null && run.signalCode === null) run.kill('SIGKILL'); });

    const readyBy = Date.now() + 3_000;
    while (!existsSync(fixture.heartbeat) && Date.now() < readyBy) await delay(25);
    assert.ok(existsSync(fixture.heartbeat), 'the fake engine worker must be ready before interrupting');
    const closed = once(run, 'close', { signal: AbortSignal.timeout(3_000) });
    run.kill(signal);
    assert.deepEqual(await closed, [null, signal]);
    await delay(100);
    const stoppedAt = readFileSync(fixture.heartbeat, 'utf8');
    assert.ok(stoppedAt.includes(`-${signal}-`), 'the worker receives the graceful signal before forced cleanup');
    await delay(150);
    assert.equal(readFileSync(fixture.heartbeat, 'utf8'), stoppedAt, 'the stubborn worker must stop');
    assert.equal(readFileSync(path.join(fixture.project, 'engine-starts'), 'utf8'), 'first\n');
    assert.deepEqual(readRunnerOutput(fixture.project, 'attempts').attempts, [
      { caseId: 'first', attempt: 1, engine: 'claude', status: 'ABORTED', costUsd: null },
    ]);
  });
}
