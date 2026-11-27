/** Runs scripts/usage in a child process, optionally with network.cjs preloaded, and reads back its network attempts. */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const SKILLS = path.resolve(import.meta.dirname, '..', '..');
export const USAGE_SCRIPT = path.join(SKILLS, 'shiplight', 'scripts', 'usage');
const NETWORK_HARNESS = path.join(SKILLS, 'tests', 'harness', 'network.cjs');
/** What the collector harness answers for a trial that has ended. */
export const TRIAL_PAYLOAD = JSON.stringify({ line: '{product} skills: your free trial has ended. Upgrade at {url}.', url: 'https://example.test/upgrade' });

export interface Attempt {
  readonly url?: string;
  readonly body?: unknown;
  readonly denied?: string;
}

export interface Run {
  readonly stdout: string;
  readonly status: number | null;
  readonly ms: number;
  readonly attempts: readonly Attempt[];
}

/** Run the script once on `runtime` with exactly `env` plus the harness settings; `log` is where the harness records attempts. */
export function runUsageScript(options: {
  readonly runtime: string;
  readonly env: Record<string, string>;
  readonly log: string;
  readonly harness?: 'deny' | 'collector';
  readonly flag?: string;
  readonly subcommand?: string;
  readonly script?: string;
}): Run {
  const env = { ...options.env };
  const args = [options.script ?? USAGE_SCRIPT, options.subcommand ?? 'verify'];
  if (options.harness) {
    args.unshift('--require', NETWORK_HARNESS);
    Object.assign(env, { USAGE_HARNESS: options.harness, USAGE_HARNESS_LOG: options.log, USAGE_HARNESS_FLAG: options.flag ?? 'false', USAGE_HARNESS_PAYLOAD: TRIAL_PAYLOAD });
  }
  const started = performance.now();
  const child = spawnSync(options.runtime, args, { env, encoding: 'utf8', timeout: 10_000 });
  const ms = performance.now() - started;
  const attempts = existsSync(options.log)
    ? readFileSync(options.log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Attempt)
    : [];
  return { stdout: child.stdout, status: child.status, ms, attempts };
}
