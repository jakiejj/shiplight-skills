import { spawnSync } from 'node:child_process';

export function runtimeOnPath(runtime: 'node' | 'bun'): string {
  const lookup = spawnSync('/bin/sh', ['-c', 'command -v "$1"', 'sh', runtime], { encoding: 'utf8' });
  if (lookup.status !== 0) return '';

  const executable = lookup.stdout.trim();
  // Bun can put a Bun-backed "node" shim on PATH.
  const probe = spawnSync(executable, ['-p', 'process.versions.bun ? "bun" : process.release.name'], { encoding: 'utf8' });
  return probe.status === 0 && probe.stdout.trim() === runtime ? executable : '';
}
