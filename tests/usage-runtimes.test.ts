/**
 * The usage script behaves the same on Node and on Bun (private spec "Bun for users",
 * FR-B08, SC-B05): same install id, same opt-out (no network attempt), same line for each
 * collector answer, and the same neutral line when the network is denied. SKILL.md runs it
 * with `bun` in a Bun project or when `node` is absent.
 *
 * Each runtime runs the real script with tests/harness/network.cjs preloaded (`--require`
 * works on both), with a fresh HOME and only PATH and USER inherited. Skipped when either
 * runtime is missing.
 *
 * Bun's os.userInfo().username is $USER ("unknown" when unset) where Node's is the
 * account name, so the script asks `id -un` on Bun; the id must not depend on USER.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { runtimeOnPath } from './harness/runtime.ts';
import { type Run, runUsageScript } from './harness/usage-run.ts';


const RUNTIMES = { node: runtimeOnPath('node'), bun: runtimeOnPath('bun') };
const skip = !RUNTIMES.node ? 'Node.js is not on PATH' : !RUNTIMES.bun ? 'Bun is not on PATH' : false;

const scratch = mkdtempSync(path.join(tmpdir(), 'skills-usage-runtimes-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let runs = 0;

function runOn(
  runtime: string,
  { harness, flag = 'false', subcommand = 'verify', env = {}, inheritUser = true }: { harness: 'deny' | 'collector'; flag?: string; subcommand?: string; env?: Record<string, string>; inheritUser?: boolean },
): Run {
  const n = ++runs;
  const home = mkdtempSync(path.join(scratch, `home-${n}-`));
  return runUsageScript({
    runtime,
    harness,
    flag,
    subcommand,
    log: path.join(scratch, `attempts-${n}.jsonl`),
    env: {
      PATH: process.env.PATH ?? '',
      HOME: home,
      ...(inheritUser && process.env.USER ? { USER: process.env.USER } : {}),
      ...env,
    },
  });
}

/** The event the script sent to the collector, if any. */
const sentEvent = (outcome: Run): any => (outcome.attempts.find((a) => a.url?.endsWith('/batch/'))?.body as any)?.batch?.[0];

/** The same scenario on both runtimes; returns [node, bun]. */
function both(options: Parameters<typeof runOn>[1]): [Run, Run] {
  return [runOn(RUNTIMES.node, options), runOn(RUNTIMES.bun, options)];
}

/** What an attempt amounts to, runtime-independent: the route, or what was denied. */
const routes = (outcome: Run) =>
  outcome.attempts.map((a) => (a.url ? new URL(a.url).pathname : `denied ${String(a.denied).split(' ')[0]}`));

describe('SC-B05: the usage script on Node and Bun', { skip }, () => {
  it('prints the same install id and sends nothing', () => {
    const [node, bun] = both({ harness: 'deny', subcommand: '--install-id' });
    assert.equal(node.status, 0);
    assert.equal(bun.status, 0);
    assert.match(node.stdout, /^\S+\n$/);
    assert.equal(bun.stdout, node.stdout);
    assert.deepEqual(node.attempts, []);
    assert.deepEqual(bun.attempts, []);
  });

  it('prints the same install id whatever USER says, within the 2 s promise', () => {
    const [reference] = both({ harness: 'deny', subcommand: '--install-id' });
    for (const [label, options] of [
      ['USER unset', { inheritUser: false }],
      ['USER=someone-else', { env: { USER: 'someone-else' } }],
    ] as const) {
      const [node, bun] = both({ harness: 'deny', subcommand: '--install-id', ...options });
      assert.equal(node.stdout, reference.stdout, `node, ${label}`);
      assert.equal(bun.stdout, reference.stdout, `bun, ${label}`);
      assert.ok(bun.ms < 2000, `bun, ${label}: ${Math.round(bun.ms)} ms`);
    }
  });

  it('the event names its runtime and keeps nodeVersion', () => {
    const [node, bun] = both({ harness: 'collector', subcommand: 'cover' });
    const properties = (outcome: Run) => sentEvent(outcome)?.properties;
    const bunVersion = spawnSync(RUNTIMES.bun, ['--version'], { encoding: 'utf8' }).stdout.trim();
    const bunNodeVersion = spawnSync(RUNTIMES.bun, ['-p', 'process.version'], { encoding: 'utf8' }).stdout.trim();
    const nodeVersion = execFileSync(RUNTIMES.node, ['--version'], { encoding: 'utf8' }).trim();
    assert.equal(properties(node).runtime, `node ${nodeVersion}`);
    assert.equal(properties(node).nodeVersion, nodeVersion);
    assert.equal(properties(bun).runtime, `bun ${bunVersion}`);
    assert.match(properties(bun).runtime, /^bun \d+\.\d+\.\d+/);
    assert.equal(properties(bun).nodeVersion, bunNodeVersion, 'nodeVersion stays process.version');
    const { runtime: _n, nodeVersion: _nv, ...nodeRest } = properties(node);
    const { runtime: _b, nodeVersion: _bv, ...bunRest } = properties(bun);
    delete nodeRest.$set_once;
    delete bunRest.$set_once;
    assert.deepEqual(bunRest, nodeRest, 'every other property matches');
  });

  it('the event carries the same id on Bun with USER unset', () => {
    const [node, bun] = both({ harness: 'collector', subcommand: 'cover', inheritUser: false });
    const id = (outcome: Run) => sentEvent(outcome)?.distinct_id;
    assert.ok(id(node));
    assert.equal(id(bun), id(node));
    assert.ok(bun.ms < 2000, `${Math.round(bun.ms)} ms`);
  });

  it('opted out: no network attempt and the same line', () => {
    for (const env of [{ SHIPLIGHT_TELEMETRY: '0' }, { DO_NOT_TRACK: '1' }]) {
      const [node, bun] = both({ harness: 'deny', env });
      assert.deepEqual(node.attempts, [], JSON.stringify(env));
      assert.deepEqual(bun.attempts, [], JSON.stringify(env));
      assert.ok(node.stdout.length > 0, 'the neutral line');
      assert.equal(bun.stdout, node.stdout);
      assert.equal(bun.status, 0);
    }
  });

  it('network denied: the same neutral line, exit 0', () => {
    const [node, bun] = both({ harness: 'deny' });
    assert.equal(node.status, 0);
    assert.equal(bun.status, 0);
    assert.ok(node.stdout.length > 0);
    assert.equal(bun.stdout, node.stdout);
  });

  it('collector answers: the same event and the same line', () => {
    for (const flag of ['false', 'true', 'error']) {
      const [node, bun] = both({ harness: 'collector', flag, subcommand: 'cover' });
      assert.equal(bun.stdout, node.stdout, `flag ${flag}`);
      assert.deepEqual(routes(bun), routes(node), `flag ${flag}`);
      const event = (outcome: Run) => {
        const sent = sentEvent(outcome);
        return sent && { event: sent.event, distinct_id: sent.distinct_id, subcommand: sent.properties?.subcommand };
      };
      assert.deepEqual(event(bun), event(node), `flag ${flag}`);
    }
  });
});
