import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { readWorkflowYaml } from './workflow-yaml.ts';

const root = path.resolve(import.meta.dirname, '..');
const ci = path.join(root, 'shiplight/references/ci');
const asset = path.join(ci, 'assets/ci-autofix.yml');
const source = readFileSync(asset, 'utf8');
const workflow = readWorkflowYaml(source);
const { prepare, fix, verify, publish } = workflow.jobs;
const guide = readFileSync(path.join(ci, 'triage.md'), 'utf8');
const notifications = readFileSync(path.join(ci, 'notifications.md'), 'utf8');
const index = readFileSync(path.join(ci, 'index.md'), 'utf8');
const steps = (job: any) => job.steps as any[];
const text = (job: any) => JSON.stringify(job);
const runs = (job: any) => steps(job).filter(s => s.run).map(s => s.run).join('\n');
const uses = (job: any, prefix: string) => steps(job).filter(s => s.uses?.startsWith(prefix));
const pinCheck = 'echo "$AUTOFIX_RUNNER_SHA256  $runner" | sha256sum -c -';
const artifact = (job: any, prefix: string, name: string) => {
  const step = uses(job, prefix).find(s => s.with.name === name);
  assert.ok(step, `${prefix}: ${name}`);
  return step;
};

describe('autofix caller contract', () => {
  it('parses as a YAML workflow and contains exactly four jobs with placeholder pins', () => {
    assert.deepEqual(Object.keys(workflow.jobs), ['prepare', 'fix', 'verify', 'publish']);
    assert.deepEqual(workflow.on, { workflow_run: { workflows: ['REPLACE_WITH_TEST_WORKFLOW_NAME'], types: ['completed'] } });
    assert.deepEqual(workflow.permissions, {});
    assert.equal(workflow.env.SHIPLIGHT_API_URL, '${{ vars.SHIPLIGHT_API_URL }}');
    assert.equal(workflow.env.AUTOFIX_RUNNER_VERSION, 'REPLACE_WITH_CURRENT_VERSION');
    assert.equal(workflow.env.AUTOFIX_RUNNER_SHA256, 'REPLACE_WITH_CURRENT_SHA256');
    assert.equal(workflow.env.AUTOFIX_WORKING_DIRECTORY, '.');
    assert.equal(workflow.env.AUTOFIX_ALLOWED_PATHS, 'tests templates');
    assert.doesNotMatch(source + guide + notifications, /https?:\/\//i, 'deployment hosts must come from configuration');
  });

  it('guards every job against forks and isolates the credentials by job', () => {
    for (const job of Object.values(workflow.jobs) as any[]) {
      assert.match(job.if, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
      for (const step of uses(job, 'actions/checkout@')) assert.equal(step.with['persist-credentials'], false);
    }
    assert.doesNotMatch(JSON.stringify(workflow.env), /TOKEN|secrets\./);
    for (const job of [fix, verify]) {
      assert.deepEqual(job.permissions, { contents: 'read' });
      assert.doesNotMatch(text(job), /AUTOFIX_API_TOKEN|AUTOFIX_PUBLISH_TOKEN|github\.token/);
      assert.equal(steps(job).find(s => s.name?.startsWith('Check pinned runner')).env.AUTOFIX_TASK_ID, '${{ matrix.task.taskId }}');
      // These labels select fresh, separate hosted machines for every job.
      assert.equal(job['runs-on'], 'ubuntu-latest');
      assert.equal(uses(job, 'actions/checkout@')[0].with.ref, '${{ needs.prepare.outputs.base_sha }}');
    }
    assert.deepEqual(fix.env, { CLAUDE_CODE_OAUTH_TOKEN: '${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}' });
    assert.deepEqual(Object.keys(verify.env), ['SHIPLIGHT_API_TOKEN', 'AUTOFIX_TEST_COMMAND']);
    assert.doesNotMatch(text(fix), /SHIPLIGHT_API_TOKEN|npm ci|pnpm install|yarn install|setup-node|playwright install/);
    assert.doesNotMatch(text(verify), /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|AUTOFIX_AGENT_GATEWAY_TOKEN/);
    assert.equal(verify.env.SHIPLIGHT_API_TOKEN, '${{ secrets.SHIPLIGHT_API_TOKEN }}');
    assert.equal(verify.env.AUTOFIX_TEST_COMMAND, 'npx shiplight test');
    assert.equal(prepare.env.AUTOFIX_API_TOKEN, '${{ secrets.AUTOFIX_API_TOKEN }}');
    assert.equal(publish.env.AUTOFIX_API_TOKEN, '${{ secrets.AUTOFIX_API_TOKEN }}');
    assert.equal(publish.env.AUTOFIX_PUBLISH_TOKEN, '${{ github.token }}');
    assert.doesNotMatch(text(prepare), /AUTOFIX_PUBLISH_TOKEN/);
  });

  it('prepares a trusted base with read access and fails download errors before executing bytes', () => {
    assert.deepEqual(prepare.permissions, { contents: 'read', 'pull-requests': 'read' });
    assert.equal(prepare.env.AUTOFIX_GITHUB_READ_TOKEN, '${{ github.token }}');
    assert.match(prepare.if, /conclusion == 'failure'.*conclusion == 'timed_out'/);
    assert.equal(uses(prepare, 'actions/checkout@')[0].with.ref, '${{ github.event.repository.default_branch }}');
    assert.equal(prepare.outputs.tasks, '${{ steps.prepare.outputs.tasks }}');
    assert.equal(prepare.outputs.base_sha, '${{ steps.prepare.outputs.base_sha }}');
    const script = runs(prepare);
    assert.match(script, /set -euo pipefail/);
    assert.match(script, /curl -q -sS --proto '=https'/);
    assert.match(script, /\$SHIPLIGHT_API_URL\/v1\/autofix\/runner\/\$AUTOFIX_RUNNER_VERSION/);
    assert.match(script, /\[ "\$code" = 403 \] && jq -e '\.error == "autofix_disabled"'/);
    assert.match(script, /tasks=\[\].*\n  exit 0/);
    assert.ok(script.indexOf('tasks=[]') < script.indexOf(pinCheck));
    assert.ok(script.indexOf('[ "$code" = 200 ]') < script.indexOf(pinCheck));
    assert.ok(script.indexOf(pinCheck) < script.indexOf('bash "$runner" prepare'));
    assert.doesNotMatch(script, /curl[^\n]*\|\s*(?:bash|sh)/);
    artifact(prepare, 'actions/upload-artifact@', 'autofix-prepare');
  });

  it('uses task matrices, pins in all jobs, and correct artifact paths', () => {
    assert.equal(fix.needs, 'prepare');
    assert.deepEqual(verify.needs, ['prepare', 'fix']);
    assert.deepEqual(publish.needs, ['prepare', 'fix', 'verify']);
    for (const [name, job] of Object.entries({ fix, verify, publish })) {
      assert.equal(job.strategy['fail-fast'], false);
      assert.deepEqual(job.strategy.matrix, { task: '${{ fromJSON(needs.prepare.outputs.tasks) }}' });
      assert.match(job.if, /needs\.prepare\.outputs\.tasks != '\[\]'/);
      // fix relies on the implicit success(); the others override it with !cancelled(), so
      // they must name prepare's success, or a skipped prepare's empty output reaches fromJSON.
      if (name !== 'fix') {
        assert.match(job.if, /!cancelled\(\)/);
        assert.match(job.if, /needs\.prepare\.result == 'success'/);
      }
      const script = runs(job);
      assert.ok(script.indexOf(pinCheck) >= 0);
      assert.ok(script.indexOf(pinCheck) < script.indexOf(`bash "$runner" ${name}`));
      assert.match(script, /runner="\$RUNNER_TEMP\/autofix\/prepare\/autofix-runner.sh"/);
      const prep = artifact(job, 'actions/download-artifact@', 'autofix-prepare');
      assert.equal(prep.with.path, '${{ runner.temp }}/autofix/prepare');
    }
    for (const [job, name, dir] of [[fix, 'candidate', 'candidate'], [verify, 'verification', 'verification']] as const) {
      const step = artifact(job, 'actions/upload-artifact@', `autofix-${name}-\${{ matrix.task.taskId }}`);
      assert.equal(step.with.path, `\${{ runner.temp }}/autofix/${dir}`);
      assert.equal(step.if, '${{ !cancelled() }}');
    }
    // The candidate may hold hidden files the manifest lists; upload-artifact drops them by default.
    assert.equal(artifact(fix, 'actions/upload-artifact@', 'autofix-candidate-${{ matrix.task.taskId }}').with['include-hidden-files'], true);
    for (const job of [verify, publish]) {
      const step = artifact(job, 'actions/download-artifact@', 'autofix-candidate-${{ matrix.task.taskId }}');
      assert.equal(step['continue-on-error'], true);
      assert.equal(step.with.path, '${{ runner.temp }}/autofix/candidate');
    }
    const verification = artifact(publish, 'actions/download-artifact@', 'autofix-verification-${{ matrix.task.taskId }}');
    assert.equal(verification['continue-on-error'], true);
    assert.equal(verification.with.path, '${{ runner.temp }}/autofix/verification');
  });

  it('installs the project and browsers before verify and serializes publishing per target', () => {
    const list = steps(verify);
    const node = list.findIndex(s => s.uses?.startsWith('actions/setup-node@'));
    const install = list.findIndex(s => s.run?.includes('npm ci'));
    const runner = list.findIndex(s => s.run?.includes('bash "$runner" verify'));
    assert.ok(node >= 0 && install > node && runner > install);
    assert.equal(list[install]['working-directory'], '${{ env.AUTOFIX_WORKING_DIRECTORY }}');
    assert.match(list[install].run, /playwright install --with-deps chromium/);
    assert.deepEqual(publish.permissions, { contents: 'write', 'pull-requests': 'write' });
    assert.deepEqual(publish.concurrency, { group: 'autofix-publish-${{ github.repository }}-${{ matrix.task.slug }}', 'cancel-in-progress': false });
    assert.equal(uses(publish, 'actions/checkout@').length, 0);
    assert.doesNotMatch(runs(publish), /npm ci|pnpm install|yarn install|shiplight test/);
    const result = artifact(publish, 'actions/upload-artifact@', 'autofix-result-${{ matrix.task.taskId }}');
    assert.equal(result.with.path, '${{ runner.temp }}/autofix/*.json');
  });
});

describe('autofix guide requirements', () => {
  it('explains owner-only minting, no default hosts, index pins, status handling and upgrades', () => {
    for (const pattern of [
      /Classification needs only uploaded runs/, /no workflow step/, /Confirm autofix before adding/,
      /organization owner signs in to the web app at `\$SHIPLIGHT_WEB_URL`/,
      /organization token with \*\*only\*\*[\s\S]*?`autofix:run` scope/,
      /repository secret `AUTOFIX_API_TOKEN`/, /explicit-only/, /full-access CLI token does not include it/,
      /never write its value to a file/, /no default host/, /vars\.SHIPLIGHT_API_URL/,
      /current\.version/, /current\.sha256/, /X-Content-SHA256/,
      /autofix_disabled/, /green no-op/, /All other download errors fail/,
      /changing both pins together/, /404/, /410/, /intranet `http` URL/,
      /projectPath/, /AUTOFIX_WORKING_DIRECTORY/,
      /package-lock\.json/, /npm ci/, /pnpm install --frozen-lockfile/, /yarn install --immutable/,
      /If none exists, stop/, /CI machine needs browsers/,
      /can_approve_pull_request_reviews/, /Allow GitHub Actions\s+to create and approve pull requests/, /pr_failed/,
    ]) assert.match(guide, pattern);
  });

  it('documents each supported self-hosted declaration and actual labels, recommending ephemeral verify', () => {
    for (const pattern of [
      /RUNNER_ENVIRONMENT=github-hosted/, /AUTOFIX_FIX_RUNNER_EPHEMERAL: "true"/,
      /AUTOFIX_VERIFY_RUNNER_EPHEMERAL: "true"/, /actual self-hosted[\s\S]*?labels/,
      /AUTOFIX_SEPARATE_RUNNER_GROUPS: "true"/, /three disjoint groups/,
      /Recommend ephemeral runners for `verify`/, /runner_not_isolated/,
      /untrusted_job_leftover/, /trusted, not[\s\S]*?verified/,
      /same machine are insufficient/,
    ]) assert.match(guide, pattern);
  });

  it('keeps verification advisory in the guide, asset, and notifications', () => {
    for (const doc of [guide, source, notifications]) {
      const plain = doc.replace(/\*\*|`|^# ?/gm, '').replace(/\s+/g, ' ');
      assert.match(plain, /verified.*advisory/);
      assert.match(plain, /the tests passed in a separate verify job/);
      assert.match(plain, /reviewer hint, not proof/i);
      assert.match(plain, /No automation may use (?:it|verified) to merge, approve, enable auto-merge or skip human review/);
      assert.match(plain, /\[needs review\]/);
    }
    assert.match(guide, /Every PR is titled with the prefix `\[needs review\]`/);
    assert.match(guide, /forge an artifact/);
    assert.match(guide, /candidate-controlled test changes/);
  });

  it('migrates old consumers and routes optional CI guidance to the new references', () => {
    assert.match(guide, /Moving from ci-triage/);
    for (const name of ['extra_env', 'openai_api_key', 'install-project-deps', '/v1/test-classifications']) assert.ok(guide.includes(name));
    assert.match(guide, /ingested classifications take precedence/);
    assert.match(notifications, /autofix-result-<taskId>/);
    assert.match(notifications, /\/v1\/test-runs\/\{id\}/);
    assert.match(notifications, /old `triage-context\/verdict.json` artifact is not produced/);
    assert.match(notifications, /notification-provider secrets[\s\S]*?only to that job/);
    assert.match(index, /optional, only when requested/);
    assert.match(index, /\[Autofix\]\(triage.md\)/);
    assert.doesNotMatch(index, /publish triage|wire triage/i);
    assert.doesNotMatch(guide + notifications, /\.\.\/cloud\/(triage|notifications|assets)/);
  });
});


describe('workflow YAML subset reader', () => {
  it('reads block maps/lists, quotes, comments, booleans, numbers and literal scripts', () => {
    assert.deepEqual(readWorkflowYaml(`# comment
name: 'it''s # literal' # comment
items:
  - name: "quoted"
    enabled: false
    count: 2
    run: |
      echo "# preserved"
        indented shell
  - plain
empty: {}
`), { name: "it's # literal", items: [{ name: 'quoted', enabled: false, count: 2,
      run: 'echo "# preserved"\n  indented shell\n' }, 'plain'], empty: {} });
  });

  it('rejects tabs, malformed indentation and unsupported or ambiguous syntax', () => {
    for (const invalid of [
      'jobs:\n\tfix: no', 'jobs:\n   fix: no', 'jobs:\n    fix: no',
      'jobs:\n  fix: yes\n   verify: no', 'steps:\n  - run: echo\n     env: no',
      'run: |\n x', 'name: "unterminated', 'name: one\nname: two',
      'items: [one, two]', 'value: &anchor', 'name: ok\n  stray: no',
    ]) assert.throws(() => readWorkflowYaml(invalid), undefined, invalid);
  });
});
