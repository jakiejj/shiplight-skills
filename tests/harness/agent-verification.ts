import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const RUNNER = path.resolve(
  import.meta.dirname,
  '../../shiplight/references/create-agent-verification/assets/run-agent-verification.ts',
);

/** The parsed JSON of the runner's summary or attempt journal in `<project>/agent-test-reports`. */
export function readRunnerOutput(project: string, kind: 'summary' | 'attempts'): any {
  const reports = path.join(project, 'agent-test-reports');
  const name = readdirSync(reports).find((file) => file.startsWith(`agent-verification-${kind}-`));
  assert.ok(name, `the runner writes its ${kind} file`);
  return JSON.parse(readFileSync(path.join(reports, name), 'utf8'));
}
