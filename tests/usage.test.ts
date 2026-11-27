/**
 * The usage script, scripts/usage (spec 001-licensed-skills FR-L03–L12, SC-L01–L05).
 *
 * Most cases run the real script in a child process with tests/harness/network.cjs
 * preloaded, which either denies every network call or plays the collector, so they bind
 * no port. The cases marked "real socket" use real TCP and are skipped where the
 * environment forbids it.
 *
 * Run: node --test 'tests/**\/*.test.ts' (Node 24 or later, which runs TypeScript).
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { runtimeOnPath } from './harness/runtime.ts';
import { type Attempt, type Run, runUsageScript, USAGE_SCRIPT as SCRIPT } from './harness/usage-run.ts';

const node = runtimeOnPath('node');
assert.ok(node, 'Node.js must be on PATH for the usage fixtures');
const nodeVersion = execFileSync(node, ['--version'], { encoding: 'utf8' }).trim();

const SKILLS = path.resolve(import.meta.dirname, '..');
const SKILL_DIR = path.join(SKILLS, 'shiplight');
/** FR-L03: the script returns within 2 s. */
const PROMISED_MS = 2000;

interface License {
  readonly product: string;
  readonly skillsVersion: string;
  readonly licenseUrl: string;
  readonly neutralLine: string;
  readonly trialFlag: string;
  readonly collector: { readonly host: string; readonly projectKey: string };
}

interface UsageModule {
  readonly DEADLINE_MS: number;
  computeInstallId(): string;
  installIdOf(machine: { hostname: string; username: string; platform: string; arch: string }): string;
  isTelemetryDisabled(env: Record<string, string | undefined>): boolean;
  parseLicense(value: unknown): License | undefined;
  render(template: string, values: Record<string, string | undefined>): string;
}

const usage = createRequire(import.meta.url)(SCRIPT) as UsageModule;
const license = usage.parseLicense(JSON.parse(readFileSync(path.join(SKILL_DIR, 'license.json'), 'utf8')));
assert.ok(license, 'license.json has every field the script needs');
const NEUTRAL = usage.render(license.neutralLine, { product: license.product, url: license.licenseUrl });
const TRIAL_LINE = `${license.product} skills: your free trial has ended. Upgrade at https://example.test/upgrade.`;

const scratch = mkdtempSync(path.join(tmpdir(), 'skills-usage-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let runs = 0;

/** Run the script once, with only the given environment (nothing inherited but PATH and HOME). */
function runUsage(options: {
  readonly env?: Record<string, string>;
  readonly harness?: 'deny' | 'collector';
  readonly flag?: string;
  readonly subcommand?: string;
  readonly script?: string;
}): Run {
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...options.env };
  return runUsageScript({ ...options, runtime: node, env, log: path.join(scratch, `attempts-${++runs}.jsonl`) });
}

function routes(run: Run): string[] {
  return run.attempts.map((attempt) => (attempt.url ? new URL(attempt.url).pathname : `denied ${attempt.denied}`));
}

function eventOf(run: Run): { event: unknown; distinct_id: unknown; properties: Record<string, unknown> } {
  const batch = run.attempts.find((attempt) => attempt.url?.endsWith('/batch/'));
  assert.ok(batch, 'an event was sent');
  const body = batch.body as { api_key: unknown; batch: Array<{ event: unknown; distinct_id: unknown; properties: Record<string, unknown> }> };
  assert.equal(body.api_key, license.collector.projectKey);
  assert.equal(body.batch.length, 1);
  return body.batch[0];
}

describe('SC-L01: telemetry on', () => {
  it('flag false: one skill_used event per use, one flag lookup, and no line', () => {
    for (let use = 0; use < 5; use++) {
      const run = runUsage({ harness: 'collector', flag: 'false', subcommand: 'cover' });
      assert.equal(run.status, 0);
      assert.equal(run.stdout, '');
      assert.deepEqual(routes(run).sort(), ['/batch/', '/flags/']);
      const event = eventOf(run);
      assert.equal(event.event, 'skill_used');
      assert.equal(event.distinct_id, usage.computeInstallId());
      assert.equal(event.properties.subcommand, 'cover');
      assert.equal(event.properties.version, license.skillsVersion);
      assert.equal(event.properties.licensed, false);
      assert.equal(event.properties.nodeVersion, nodeVersion);
      assert.equal(event.properties.runtime, `node ${nodeVersion}`);
      assert.equal(event.properties.$ip, null);
      assert.equal(event.properties.$geoip_disable, true);
      const setOnce = event.properties.$set_once as Record<string, unknown>;
      assert.match(String(setOnce.first_skill_use_at), /^\d{4}-\d{2}-\d{2}T/);
    }
  });

  it('flag true: the payload line on every use, five uses in a row', () => {
    for (let use = 0; use < 5; use++) {
      const run = runUsage({ harness: 'collector', flag: 'true' });
      assert.equal(run.status, 0);
      assert.equal(run.stdout, `${TRIAL_LINE}\n`);
      assert.equal(routes(run).filter((route) => route === '/batch/').length, 1);
    }
  });

  it('a project that does not define the flag has no trial length set: no line', () => {
    assert.equal(runUsage({ harness: 'collector', flag: 'absent' }).stdout, '');
  });

  it('asks for the one flag named in license.json, for this install', () => {
    const lookup = runUsage({ harness: 'collector' }).attempts.find((attempt) => attempt.url?.includes('/flags/'));
    assert.ok(lookup);
    assert.deepEqual(lookup.body, {
      api_key: license.collector.projectKey,
      distinct_id: usage.computeInstallId(),
      flag_keys_to_evaluate: [license.trialFlag],
      geoip_disable: true,
    });
  });

  it('honours SHIPLIGHT_TELEMETRY_HOST over the collector in license.json', () => {
    const run = runUsage({ harness: 'collector', env: { SHIPLIGHT_TELEMETRY_HOST: 'https://collector.example.test/' } });
    assert.ok(run.attempts.length > 0);
    for (const attempt of run.attempts) assert.ok(attempt.url?.startsWith('https://collector.example.test/'), attempt.url);
  });

  it('reports a subcommand name only, never the text after it', () => {
    assert.equal(eventOf(runUsage({ harness: 'collector', subcommand: 'cover the checkout flow' })).properties.subcommand, 'other');
  });
});

describe('no location: every request carries the opt-out', () => {
  /** The opt-out a captured request lacks, if any: event properties and the flag lookup spell it differently. */
  function missingOptOut(attempt: Attempt): string | undefined {
    const route = attempt.url ? new URL(attempt.url).pathname : '';
    if (route === '/batch/') {
      const body = attempt.body as { batch?: Array<{ properties?: Record<string, unknown> }> };
      const items = body.batch ?? [];
      if (items.length === 0) return `${route}: no events`;
      const bad = items.find((item) => item.properties?.$geoip_disable !== true || item.properties?.$ip !== null);
      return bad ? `${route}: an event without $geoip_disable: true and $ip: null` : undefined;
    }
    if (route === '/flags/') {
      return (attempt.body as Record<string, unknown>).geoip_disable === true ? undefined : `${route}: no geoip_disable: true`;
    }
    return `${route || 'an unknown request'}: not a request the script should send`;
  }

  it('the event and the flag lookup, in every collector state and with a license key', () => {
    const attempts: Attempt[] = [];
    for (const flag of ['false', 'true', 'absent', 'error', 'bad-payload', 'refuse']) {
      attempts.push(...runUsage({ harness: 'collector', flag }).attempts);
      attempts.push(...runUsage({ harness: 'collector', flag, env: { SHIPLIGHT_SKILLS_LICENSE: 'key' } }).attempts);
    }
    assert.deepEqual([...new Set(attempts.map((attempt) => new URL(attempt.url ?? 'x:/').pathname))].sort(), ['/batch/', '/flags/']);
    assert.deepEqual(attempts.map(missingOptOut).filter(Boolean), []);
  });

  it('the check can fail', () => {
    assert.deepEqual(
      [
        { url: 'https://c.test/batch/', body: { batch: [{ properties: { $geoip_disable: true } }] } },
        { url: 'https://c.test/flags/?v=2', body: { api_key: 'k' } },
        { url: 'https://c.test/decide/', body: {} },
      ].map(missingOptOut),
      ['/batch/: an event without $geoip_disable: true and $ip: null', '/flags/: no geoip_disable: true', '/decide/: not a request the script should send'],
    );
  });
});

describe('SC-L02: telemetry off', () => {
  for (const [name, env] of [
    ['SHIPLIGHT_TELEMETRY=0', { SHIPLIGHT_TELEMETRY: '0' }],
    ['SHIPLIGHT_TELEMETRY=off', { SHIPLIGHT_TELEMETRY: 'off' }],
    ['DO_NOT_TRACK=1', { DO_NOT_TRACK: '1' }],
    ['DO_NOT_TRACK=2', { DO_NOT_TRACK: '2' }],
  ] as const) {
    it(`${name}: no network call at all, and the neutral line on every use`, () => {
      for (let use = 0; use < 5; use++) {
        const run = runUsage({ harness: 'deny', env });
        assert.equal(run.status, 0);
        assert.deepEqual(run.attempts, []);
        assert.equal(run.stdout, `${NEUTRAL}\n`);
      }
    });
  }

  it('the harness can fail: with telemetry on it records the attempts it denies', () => {
    const run = runUsage({ harness: 'deny' });
    assert.ok(run.attempts.some((attempt) => attempt.denied), 'the deny harness saw the script try the network');
    assert.equal(run.stdout, `${NEUTRAL}\n`, 'a denied lookup is a failed lookup (FR-L09)');
  });

  it('the neutral line has no trial wording', () => {
    assert.doesNotMatch(NEUTRAL, /trial/i);
    assert.ok(NEUTRAL.includes(license.product) && NEUTRAL.includes(license.licenseUrl));
  });
});

describe('SC-L03: a license key', () => {
  const key = { SHIPLIGHT_SKILLS_LICENSE: 'any-value' };
  it('no line in any state', () => {
    assert.equal(runUsage({ harness: 'deny', env: { ...key, SHIPLIGHT_TELEMETRY: '0' } }).stdout, '');
    for (const flag of ['false', 'true', 'error', 'refuse', 'stall']) {
      const run = runUsage({ harness: 'collector', flag, env: key });
      assert.equal(run.status, 0);
      assert.equal(run.stdout, '', `flag ${flag}`);
    }
  });

  it('the event is still sent, with licensed: true, unless telemetry is off', () => {
    const run = runUsage({ harness: 'collector', flag: 'true', env: key });
    assert.equal(eventOf(run).properties.licensed, true);
    assert.deepEqual(runUsage({ harness: 'deny', env: { ...key, DO_NOT_TRACK: '1' } }).attempts, []);
  });

  it('an empty or blank value is no key', () => {
    assert.equal(runUsage({ harness: 'deny', env: { SHIPLIGHT_SKILLS_LICENSE: ' ', SHIPLIGHT_TELEMETRY: '0' } }).stdout, `${NEUTRAL}\n`);
  });
});

describe('SC-L04: a collector that stalls, refuses or answers badly', () => {
  for (const flag of ['stall', 'hang', 'refuse', 'error', 'bad-payload']) {
    it(`${flag}: exit 0, the neutral line, within 2 s`, () => {
      const run = runUsage({ harness: 'collector', flag });
      assert.equal(run.status, 0);
      assert.equal(run.stdout, `${NEUTRAL}\n`);
      assert.ok(run.ms < PROMISED_MS, `took ${Math.round(run.ms)} ms`);
    });
  }

  it('real socket: a refused connection', () => {
    // Port 9 (discard) has no listener on a developer machine or a CI runner.
    const run = runUsage({ env: { SHIPLIGHT_TELEMETRY_HOST: 'http://127.0.0.1:9' } });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, `${NEUTRAL}\n`);
    assert.ok(run.ms < PROMISED_MS, `took ${Math.round(run.ms)} ms`);
  });

  it('real socket: a collector that accepts and never answers', async (t) => {
    const sockets = new Set<Socket>();
    const server: Server = createServer((socket) => sockets.add(socket));
    const listening = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(0, '127.0.0.1', () => resolve(true));
    });
    if (!listening) {
      t.skip('this environment does not allow binding 127.0.0.1');
      return;
    }
    try {
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const started = performance.now();
      const child = await new Promise<{ stdout: string; status: number | null }>((resolve) => {
        // Asynchronous, so this process keeps accepting while the script waits on it.
        import('node:child_process').then(({ execFile }) => {
          const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', SHIPLIGHT_TELEMETRY_HOST: `http://127.0.0.1:${address.port}` };
          const proc = execFile(node, [SCRIPT, 'verify'], { env, timeout: 10_000 }, (_error, stdout) => resolve({ stdout, status: proc.exitCode }));
        });
      });
      const ms = performance.now() - started;
      assert.equal(child.status, 0);
      assert.equal(child.stdout, `${NEUTRAL}\n`);
      assert.ok(ms < PROMISED_MS, `took ${Math.round(ms)} ms`);
      assert.ok(sockets.size > 0, 'the script did reach the stalling collector');
    } finally {
      for (const socket of sockets) socket.destroy();
      server.close();
    }
  });

  it('a missing license.json: no line, exit 0, no network', () => {
    const dir = path.join(scratch, 'no-license', 'scripts');
    mkdirSync(dir, { recursive: true });
    copyFileSync(SCRIPT, path.join(dir, 'usage'));
    const run = runUsage({ harness: 'deny', script: path.join(dir, 'usage') });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, '');
    assert.deepEqual(run.attempts, []);
  });

  it('the script stops itself well inside the promise', () => {
    assert.ok(usage.DEADLINE_MS < PROMISED_MS - 300);
  });
});

describe('FR-L12: names and URLs come from license.json and the flag payload', () => {
  /** What the script's own text must not hold: a URL, a project key or the product name. */
  function fixedNames(text: string, product: string): string[] {
    const found: string[] = [];
    for (const pattern of [/https?:\/\/[^\s'"`]+/g, /\bphc_[A-Za-z0-9]+/g, new RegExp(`\\b${product}\\b`, 'g')]) {
      for (const match of text.matchAll(pattern)) found.push(match[0]);
    }
    return found;
  }

  it('the script holds none', () => {
    assert.deepEqual(fixedNames(readFileSync(SCRIPT, 'utf8'), license.product), []);
  });

  it('the check can fail', () => {
    assert.deepEqual(fixedNames(`const host = 'https://collector.example'; // ${license.product} phc_abc`, license.product), [
      'https://collector.example',
      'phc_abc',
      license.product,
    ]);
  });
});

describe('FR-L03: the skill tells the agent to run the script', () => {
  it('SKILL.md runs scripts/usage for every subcommand and shows its line verbatim', () => {
    const skill = readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
    assert.match(skill, /node <this skill's directory>\/scripts\/usage <subcommand>/);
    assert.match(skill, /every subcommand, `help` and `support` included/i);
    assert.match(skill, /verbatim/);
  });
});

describe('SC-L07: extending one install\'s trial (FR-L14)', () => {
  it('--install-id prints the install id and makes no network call, whatever the switches say', () => {
    for (const env of [{}, { SHIPLIGHT_TELEMETRY: '0' }, { SHIPLIGHT_SKILLS_LICENSE: 'key' }]) {
      const run = runUsage({ harness: 'deny', subcommand: '--install-id', env });
      assert.equal(run.status, 0);
      assert.equal(run.stdout, `${usage.computeInstallId()}\n`);
      assert.deepEqual(run.attempts, [], 'nothing was sent');
    }
  });

  it('--install-id needs no license.json', () => {
    const dir = path.join(scratch, 'install-id-only', 'scripts');
    mkdirSync(dir, { recursive: true });
    copyFileSync(SCRIPT, path.join(dir, 'usage'));
    const run = runUsage({ harness: 'deny', subcommand: '--install-id', script: path.join(dir, 'usage') });
    assert.equal(run.stdout, `${usage.computeInstallId()}\n`);
    assert.deepEqual(run.attempts, []);
  });

  it('an extended trial is a false flag for that install: an event, and no line', () => {
    // The extension lives in the flag's condition (the service evaluates it); what reaches
    // the script is the flag's answer, false.
    for (let use = 0; use < 3; use++) {
      const run = runUsage({ harness: 'collector', flag: 'false' });
      assert.equal(run.stdout, '');
      assert.equal(eventOf(run).event, 'skill_used');
    }
  });
});

describe("SC-L05: the CLI's install id and telemetry switches", () => {
  it('the recipe: SHA-256 of host:user:platform:arch', () => {
    assert.equal(
      usage.installIdOf({ hostname: 'host', username: 'user', platform: 'darwin', arch: 'arm64' }),
      '9470d0d41d9fd43c4d30cf036d31af430743154aad5650c0b7c67779b25560b1', // sha256("host:user:darwin:arm64")
    );
  });

  // The CLI's telemetry client, when this checkout has it (the monorepo). An export of the
  // skills alone skips these; the recipe test above still pins the derivation.
  const cliClient = path.resolve(SKILLS, '..', '..', 'oss', 'cli', 'packages', 'telemetry', 'src', 'client.ts');
  const haveCli = existsSync(cliClient);

  interface CliTelemetry {
    computeInstallId(): string;
    isTelemetryDisabled(env: Record<string, string | undefined>): boolean;
    createTelemetryClient(options: {
      product: string;
      version: string;
      env: Record<string, string | undefined>;
      fetchImpl: (input: string, init?: { body?: string }) => Promise<{ ok: boolean; status: number }>;
    }): { capture(event: string, properties?: Record<string, unknown>): void; flush(): Promise<void> };
  }
  const loadCli = async (): Promise<CliTelemetry> => (await import(cliClient)) as CliTelemetry;

  it("equals the CLI's computeInstallId on this machine", { skip: !haveCli && 'oss/cli is not in this checkout' }, async () => {
    const cli = await loadCli();
    assert.equal(usage.computeInstallId(), cli.computeInstallId());
    const shown = runUsage({ harness: 'deny', subcommand: '--install-id' });
    assert.equal(shown.stdout, `${cli.computeInstallId()}\n`, '--install-id shows it');
    assert.deepEqual(shown.attempts, []);
    const event = eventOf(runUsage({ harness: 'collector' }));
    assert.equal(event.distinct_id, cli.computeInstallId(), 'the event carries it');
  });

  it('reads SHIPLIGHT_TELEMETRY and DO_NOT_TRACK exactly as the CLI does', { skip: !haveCli && 'oss/cli is not in this checkout' }, async () => {
    const cli = await loadCli();
    const values = [undefined, '', ' ', '0', '1', '2', 'false', 'FALSE', ' off ', 'no', 'yes', 'true', 'on'];
    for (const own of values) {
      for (const doNotTrack of values) {
        const env = { SHIPLIGHT_TELEMETRY: own, DO_NOT_TRACK: doNotTrack };
        assert.equal(usage.isTelemetryDisabled(env), cli.isTelemetryDisabled(env), JSON.stringify(env));
      }
    }
  });

  it("sends to the CLI's collector and project, with the CLI's envelope", { skip: !haveCli && 'oss/cli is not in this checkout' }, async () => {
    const cli = await loadCli();
    const sent: Array<{ url: string; body: { api_key: string; batch: Array<Record<string, unknown>> } }> = [];
    const client = cli.createTelemetryClient({
      product: 'cli',
      version: 'test',
      env: {},
      fetchImpl: async (url, init) => {
        sent.push({ url, body: JSON.parse(init?.body ?? '{}') as (typeof sent)[number]['body'] });
        return { ok: true, status: 200 };
      },
    });
    client.capture('cli_command');
    await client.flush();
    assert.equal(sent.length, 1);
    const cliUrl = new URL(sent[0].url);
    // O5 (owner, 2026-10-26): the skills use the CLI's project, assumed owner-controlled until
    // 2026-11-01. Moving them to another collector is the `collector` line of license.json;
    // change this expectation in the same commit.
    assert.equal(`${license.collector.host.replace(/\/+$/, '')}/batch/`, `${cliUrl.origin}${cliUrl.pathname}`);
    assert.equal(license.collector.projectKey, sent[0].body.api_key);

    const skill = runUsage({ harness: 'collector' }).attempts.find((attempt) => attempt.url?.endsWith('/batch/'));
    assert.ok(skill);
    const skillBody = skill.body as { api_key: string; batch: Array<Record<string, unknown>> };
    assert.deepEqual(Object.keys(skillBody).sort(), Object.keys(sent[0].body).sort());
    assert.deepEqual(Object.keys(skillBody.batch[0]).sort(), Object.keys(sent[0].body.batch[0]).sort());
    const cliProperties = sent[0].body.batch[0].properties as Record<string, unknown>;
    const skillProperties = skillBody.batch[0].properties as Record<string, unknown>;
    for (const key of Object.keys(cliProperties)) assert.ok(key in skillProperties, `the skills send the CLI's ${key}`);
  });
});
