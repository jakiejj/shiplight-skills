/**
 * Bun projects get Bun-only guidance (private spec "Bun for users", FR-B01, FR-B04,
 * FR-B08, SC-B02). Fails when Bun guidance in the skills, the README, the Bun CI template
 * or the agent-verification runner's Bun setup contains a command word, when a file that
 * gives Bun forms gives an npm-form command without its Bun form, when a reference that
 * gives npm commands stops pointing at the one manager rule, or when the runner stops
 * picking the project's manager.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { RUNNER } from './harness/agent-verification.ts';
import { markdownFiles } from './harness/markdown-files.ts';
import { runtimeOnPath } from './harness/runtime.ts';
import { readWorkflowYaml } from './workflow-yaml.ts';

const root = path.resolve(import.meta.dirname, '..');
const skill = path.join(root, 'shiplight');
const references = path.join(skill, 'references');
const rulePath = path.join(references, '_shared/package-manager.md');
const rule = readFileSync(rulePath, 'utf8');
const bunWorkflowPath = path.join(references, 'ci/assets/e2e-github-hosted-bun.yml');
const bunWorkflowSource = readFileSync(bunWorkflowPath, 'utf8');
const runnerSource = readFileSync(RUNNER, 'utf8');

/** Command words (spec Terms): npx, npm, pnpm, yarn, node, tsx used as a command, incl. `.cmd`. */
const COMMAND_WORD = /(?:^|[\s;&|(`"'=])(npx|npm|pnpm|yarn|node|tsx)(?:\.cmd)?(?=$|[\s;&|)`"'])/;
const NPM_COMMAND = /^(npx|npm|pnpm|yarn|node|tsx)(?:\.cmd)?\s/;
const BUN_COMMAND = /^bunx? /;
/** The browser install; the rule's row is the source, and every copy must match it. */
const BUN_BROWSER_INSTALL = 'bun run --bun playwright install';

/**
 * The commands in a snippet: split on `&&`, `;` and `|`, with `cd …` steps, `VAR=value`
 * prefixes and a leading `label:` (as in `latest:  npm view …`) dropped.
 */
function commands(snippet: string): string[] {
  return snippet
    .split(/\s*(?:&&|;|\|\|?)\s*/)
    .map((part) => part.replace(/^[a-z][\w-]*:\s+/, '').replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '').trim())
    .filter((part) => part && !/^cd\s/.test(part));
}

type Snippet = { text: string; bunContext: boolean };

/**
 * Every command-like snippet in a Markdown file (inline code spans, fenced and indented
 * code lines), and whether it sits in Bun guidance: a section whose heading names Bun, a
 * block (paragraph or list item) that starts "In a Bun project" or "With Bun", the code
 * blocks a Bun lead-in (a block naming Bun and ending in ":") introduces, and a span a
 * parenthesis ties to "in a Bun project".
 */
function snippets(markdown: string): Snippet[] {
  const found: Snippet[] = [];
  let fenced = false;
  let bunSection = false;
  let sectionLevel = 0;
  let bunLeadIn = false;
  let block: string[] = [];
  const flush = () => {
    if (block.length === 0) return;
    const text = block
      .map((line) => line.trim())
      .join(' ')
      .replace(/^(?:>\s*)?(?:[-*]|\d+\.)?\s*/, '');
    // An indented code block is code, like a fenced one: a Bun lead-in covers it.
    const indentedCode = block.every((line) => /^ {4,}\S/.test(line) && !line.includes('`'));
    const bunBlock = bunSection || (indentedCode ? bunLeadIn : /^(?:In a Bun project|With Bun)\b/.test(text));
    for (const line of block) {
      for (const match of line.matchAll(/`([^`]+)`/g)) found.push({ text: match[1].trim(), bunContext: bunBlock });
      if (/^ {4,}\S/.test(line) && !line.includes('`')) found.push({ text: line.trim(), bunContext: bunBlock });
    }
    for (const match of text.matchAll(/in a Bun project,?\s+`([^`]+)`|`([^`]+)`\)?\s+in a Bun project/g)) {
      found.push({ text: (match[1] ?? match[2]).trim(), bunContext: true });
    }
    bunLeadIn = !indentedCode && /\bBun\b/.test(text) && /:$/.test(text);
    block = [];
  };
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) {
      flush();
      if (fenced) bunLeadIn = false; // a lead-in introduces only the code block right after it
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      found.push({ text: line.trim(), bunContext: bunSection || bunLeadIn });
      continue;
    }
    const heading = /^(#+)\s+(.*)/.exec(line);
    if (heading) {
      flush();
      bunLeadIn = false;
      if (bunSection && heading[1].length <= sectionLevel) bunSection = false;
      if (!bunSection && /\bBun\b/.test(heading[2])) {
        bunSection = true;
        sectionLevel = heading[1].length;
      }
      continue;
    }
    if (!line.trim() || /^\s*(?:>\s*)?(?:[-*]|\d+\.)\s/.test(line)) flush();
    if (line.trim()) block.push(line);
  }
  flush();
  return found;
}

/** The rule's table as [npm form, Bun form] pairs; a `<placeholder>` matches any text. */
const TABLE: Array<[npm: string, bun: string]> = rule
  .split('\n')
  .filter((line) => line.startsWith('| `'))
  .flatMap((row) => {
    const [, npmCell, bunCell] = row.split('|');
    const spans = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    const npm = spans(npmCell);
    const bun = spans(bunCell);
    assert.equal(npm.length, bun.length, `the rule's row pairs its forms: ${row}`);
    return npm.map((form, index): [string, string] => [form, bun[index]]);
  });

/** The Bun form the rule's table gives for an npm-form command, if it has a row for it. */
function bunFormOf(command: string): string | undefined {
  for (const [npm, bun] of TABLE) {
    const names: string[] = [];
    const pattern = npm
      .split(/(\s?<[a-z]+>)/)
      .map((part) => {
        const placeholder = /^(\s?)<([a-z]+)>$/.exec(part);
        if (!placeholder) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        names.push(placeholder[2]);
        return placeholder[1] ? '(?: (.+))?' : '(\\S+?)';
      })
      .join('');
    const match = new RegExp(`^${pattern}$`).exec(command);
    if (!match) continue;
    let result = bun;
    names.forEach((name, index) => {
      const value = match[index + 1];
      result = result.replace(new RegExp(`(\\s?)<${name}>`), (_all, space: string) => (value ? `${space}${value}` : ''));
    });
    return result;
  }
  return undefined;
}

/**
 * What is wrong with a file's Bun guidance:
 * - a Bun command, or any command in Bun guidance, contains a command word;
 * - a file that gives Bun forms gives an npm-form command without the Bun form the
 *   rule's table maps it to;
 * - a file that gives npm-form commands and no Bun ones does not link the rule.
 */
function bunGuidanceFindings(markdown: string, { requireRuleLink = true } = {}): string[] {
  const findings: string[] = [];
  const bunCommands = new Set<string>();
  const npmCommands: string[] = [];
  for (const { text, bunContext } of snippets(markdown)) {
    const parts = commands(text);
    const isBun = parts.some((part) => BUN_COMMAND.test(part));
    if ((isBun || bunContext) && COMMAND_WORD.test(text)) findings.push(`command word in Bun guidance: ${text}`);
    for (const part of parts) {
      if (BUN_COMMAND.test(part)) bunCommands.add(part);
      else if (NPM_COMMAND.test(part)) npmCommands.push(part);
    }
  }
  if (bunCommands.size > 0) {
    for (const command of npmCommands) {
      const bun = bunFormOf(command);
      if (bun && !bunCommands.has(bun)) findings.push(`${command} without its Bun form ${bun}`);
    }
  } else if (requireRuleLink && npmCommands.length > 0 && !/package-manager\.md/.test(markdown)) {
    findings.push(`${npmCommands[0]} without the manager rule`);
  }
  return findings;
}

const readme = path.join(root, 'README.md');
const files = [path.join(skill, 'SKILL.md'), ...markdownFiles(references), readme];
const relative = (file: string) => path.relative(root, file);
const read = (file: string) => readFileSync(file, 'utf8');
// No rule link needed: commands for the app under test (its own manager), the CI paths
// not offered in Bun projects (ci/index.md says so), a template copied into the project,
// where the rule is not at hand, and the README, which the skill does not load.
const NO_RULE_LINK = new Set([
  'shiplight/references/create-agent-verification/assets/agent-test-template.md',
  'shiplight/references/verify.md',
  'shiplight/references/review/security.md',
  'shiplight/references/ci/triage.md',
  'shiplight/references/ci/shiplight-hosted.md',
  'README.md',
]);
const findingsFor = (file: string, markdown = read(file)) =>
  file === rulePath ? [] : bunGuidanceFindings(markdown, { requireRuleLink: !NO_RULE_LINK.has(relative(file)) });

describe('FR-B04: one manager rule', () => {
  it('states the walk-up rule, the user choice recorded as packageManager, and the conflict question', () => {
    assert.match(rule, /`packageManager`/);
    assert.match(rule, /bun\.lock/);
    assert.match(rule, /bun\.lockb/);
    assert.match(rule, /walk up/i);
    assert.match(rule, /conflict/i);
    assert.match(rule, /Ask the user/);
    assert.match(rule, /before you run the CLI/);
  });

  it('every row pairs an npm form with a Bun form that has no command word', () => {
    assert.ok(TABLE.length >= 10, 'the table lists the Bun forms');
    for (const [npm, bun] of TABLE) {
      assert.match(npm, NPM_COMMAND, `not an npm-form command: ${npm}`);
      assert.match(bun, BUN_COMMAND, `not a Bun command: ${bun}`);
      assert.doesNotMatch(bun, COMMAND_WORD, `command word in Bun form: ${bun}`);
    }
  });

  it('maps npm-form commands through the table, env prefixes and cd steps dropped', () => {
    assert.equal(bunFormOf('npx shiplight setup-api-token'), 'bun run --bun shiplight setup-api-token');
    assert.equal(bunFormOf('npx playwright install --with-deps chromium'), 'bun run --bun playwright install --with-deps chromium');
    assert.equal(bunFormOf('npm ci'), 'bun install --frozen-lockfile');
    assert.equal(bunFormOf('npm install'), 'bun install');
    assert.equal(bunFormOf('tsx tests/agent/run-agent-verification.ts'), 'bun tests/agent/run-agent-verification.ts');
    assert.equal(bunFormOf('npx add-mcp x'), undefined);
    assert.deepEqual(commands('SHIPLIGHT_REPORT_TO_CLOUD=1 npx shiplight report'), ['npx shiplight report']);
    assert.deepEqual(commands('cd tests/agent/x/ui && PWDEBUG=console npx shiplight test'), ['npx shiplight test']);
  });
});

describe('SC-B02: Bun guidance has no command words', () => {
  it('SKILL.md, every reference and the README pass', () => {
    let bunCommands = 0;
    for (const file of files) {
      assert.deepEqual(findingsFor(file), [], relative(file));
      bunCommands += snippets(read(file)).filter(({ text }) => commands(text).some((c) => BUN_COMMAND.test(c))).length;
    }
    assert.ok(bunCommands >= 30, `found only ${bunCommands} Bun commands`);
  });

  it('a Bun lead-in covers only the code block right after it', () => {
    const markdown = 'In a Bun project:\n\n```sh\nbun run test\n```\n\nOtherwise:\n\n```sh\nnpm test\n```\n\n```sh\nnpm ci\n```\n';
    const context = Object.fromEntries(snippets(markdown).map(({ text, bunContext }) => [text, bunContext]));
    assert.deepEqual(context, { 'bun run test': true, 'npm test': false, 'npm ci': false });
    const direct = 'With Bun:\n\n```sh\nbun install\n```\n```sh\nnpm install\n```\n';
    assert.deepEqual(snippets(direct).map(({ bunContext }) => bunContext), [true, false]);
    assert.deepEqual(bunGuidanceFindings(direct), []);
    const indented = 'In a Bun project, run:\n\n    bun run --bun shiplight test\n\nOtherwise:\n\n    npm test\n';
    assert.deepEqual(snippets(indented).map(({ text, bunContext }) => [text, bunContext]), [
      ['bun run --bun shiplight test', true],
      ['npm test', false],
    ]);
    assert.notDeepEqual(bunGuidanceFindings(indented.replace('bun run --bun shiplight test', 'npx shiplight test')), []);
  });

  it('the command-word pattern', () => {
    for (const bad of ['bun run --bun shiplight test && npx playwright', 'bunx --bun node x.js', 'bun x; npm.cmd ci']) {
      assert.match(bad, COMMAND_WORD);
    }
    for (const ok of [
      'bun -p "require(\'./node_modules/shiplightai/package.json\').version"',
      'bunx --bun --package @shiplightai/mcp@latest shiplight-mcp',
      'bun tests/agent/run-agent-verification.ts',
    ]) {
      assert.doesNotMatch(ok, COMMAND_WORD);
    }
  });

  // Each mutation turns Bun guidance back into npm guidance: the regressions the guard is for.
  const mutations: Array<[why: string, file: string, from: string, to: string]> = [
    ['a Bun paragraph names the npm token command', 'shiplight/references/support.md',
      '`bun run --bun shiplight setup-api-token`', '`npx shiplight setup-api-token`'],
    ['an env-prefixed npm command in a Bun section', 'shiplight/references/ci/github-hosted.md',
      '- `bun run --bun shiplight report` with', '- `SHIPLIGHT_REPORT_TO_CLOUD=1 npx shiplight report` with'],
    ['an env-prefixed npm command in a Bun code block', 'README.md',
      'bunx --bun add-mcp "bunx --bun --package @shiplightai/mcp@latest shiplight-mcp" -n shiplight --env PWDEBUG=console -a claude-code -y',
      'PWDEBUG=console npx -y add-mcp "npx -y @shiplightai/mcp@latest" -n shiplight -a claude-code -y'],
    ['a parenthesis tied to a Bun project', 'shiplight/references/setup-test-auth.md',
      '(`bun run --bun shiplight setup-api-token` in a Bun project', '(`npx shiplight setup-api-token` in a Bun project'],
    ['a Bun package script', 'shiplight/references/create-agent-verification/runner.md',
      '"agent:verify": "bun tests/agent/run-agent-verification.ts"', '"agent:verify": "tsx tests/agent/run-agent-verification.ts"'],
    ['a Bun form dropped from a file that gives Bun forms', 'README.md',
      '`bunx --bun skills@latest update -y`', ''],
  ];
  for (const [why, file, from, to] of mutations) {
    it(`catches ${why} (${file})`, () => {
      const full = path.join(root, file);
      const markdown = read(full);
      assert.ok(markdown.includes(from), `${file} still has the text this case mutates`);
      assert.notDeepEqual(findingsFor(full, markdown.replace(from, to)), [], 'the guard missed it');
    });
  }
});

describe('FR-B08: the usage launcher', () => {
  it('SKILL.md runs scripts/usage with bun in a Bun project or without node', () => {
    const skillMd = readFileSync(path.join(skill, 'SKILL.md'), 'utf8');
    assert.match(skillMd, /`bun <this skill's directory>\/scripts\/usage <subcommand>`/);
    assert.match(skillMd, /package-manager\.md`, applied from the\s+working folder, resolves Bun \([^)]*\), or when `node` is\s+not on `PATH`/);
    // The Bun form and its condition come before the node command an agent would copy.
    assert.ok(skillMd.indexOf('`bun <this skill') < skillMd.indexOf('node <this skill'), 'bun form first');
  });
});

// The YAML reader takes no flow sequences (`branches: [main]`), so the header
// (name and triggers) is compared as text and only the jobs are parsed.
const header = (source: string) => source.slice(0, source.indexOf('\njobs:'));
const jobs = (source: string) => readWorkflowYaml(source.slice(source.indexOf('\njobs:') + 1));

describe('FR-B01: the Bun GitHub-hosted CI template', () => {
  const workflow = jobs(bunWorkflowSource);
  const steps = workflow.jobs.e2e.steps as any[];
  const runs = steps.filter((s) => s.run).map((s) => s.run as string);

  it('contains no command word and no Node setup', () => {
    for (const line of bunWorkflowSource.split('\n')) assert.doesNotMatch(line, COMMAND_WORD, line);
    assert.doesNotMatch(bunWorkflowSource, /setup-node/);
  });

  it('sets up pinned Bun, installs frozen, installs the browser, tests and reports', () => {
    const setup = steps.find((s) => s.uses?.startsWith('oven-sh/setup-bun@'));
    assert.match(setup.uses, /^oven-sh\/setup-bun@v\d+$/, 'pinned to a major like the other actions');
    assert.equal(setup.with['bun-version-file'], 'package.json');
    assert.deepEqual(runs, [
      'bun install --frozen-lockfile',
      `${BUN_BROWSER_INSTALL} --with-deps chromium`,
      'bun run --bun shiplight test',
      'bun run --bun shiplight report',
    ]);
    const report = steps.find((s) => s.run === 'bun run --bun shiplight report');
    assert.equal(report.if, 'always()');
    assert.equal(report.env.SHIPLIGHT_REPORT_TO_CLOUD, '1');
    assert.equal(workflow.jobs.e2e.env.SHIPLIGHT_API_URL, '${{ vars.SHIPLIGHT_API_URL }}');
  });

  it('keeps the same triggers and env as the npm template', () => {
    const npmSource = readFileSync(path.join(references, 'ci/assets/e2e-github-hosted.yml'), 'utf8');
    assert.equal(header(bunWorkflowSource), header(npmSource));
    const npm = jobs(npmSource);
    assert.deepEqual(workflow.jobs.e2e.env, npm.jobs.e2e.env);
    assert.equal(workflow.jobs.e2e['runs-on'], npm.jobs.e2e['runs-on']);
  });

  it('/shiplight ci offers only it in a Bun project, with packageManager recorded first', () => {
    const index = read(path.join(references, 'ci/index.md'));
    assert.match(index, /Shiplight-hosted and autofix workflows\s+are not available for Bun projects yet/);
    const guide = read(path.join(references, 'ci/github-hosted.md'));
    assert.match(guide, /assets\/e2e-github-hosted-bun\.yml/);
    assert.match(guide, /`bun run --bun shiplight test`, not `bun run test`/);
    assert.match(guide, /`bun-version-file` must name the\s+`package\.json` that holds the `packageManager` field/);
    assert.match(guide, /Only when no folder has the field[\s\S]*?record `"packageManager": "bun@<version>"`/);
  });

  it('shares the browser install with the rule and the runner', () => {
    assert.ok(rule.includes(`\`${BUN_BROWSER_INSTALL} <args>\``));
    assert.ok(runnerSource.includes(`['${BUN_BROWSER_INSTALL.split(' ').join("', '")}', 'chromium']`));
    for (const file of files) {
      for (const { text } of snippets(read(file))) {
        for (const command of commands(text).filter((c) => BUN_COMMAND.test(c) && /playwright install/.test(c))) {
          assert.ok(command.startsWith(`${BUN_BROWSER_INSTALL} `), `${relative(file)}: ${command}`);
        }
      }
    }
  });

  it("the runner's Bun setup commands are Bun commands with no command word", () => {
    const table = /const UI_SETUP_COMMANDS[\s\S]*?\n  bun: \{([\s\S]*?)\n  \},/.exec(runnerSource);
    assert.ok(table, 'UI_SETUP_COMMANDS.bun is found');
    const bunCommands = [...table[1].matchAll(/(\w+): \[([^\]]*)\]/g)].map(([, field, list]) => [
      field,
      [...list.matchAll(/'([^']*)'/g)].map((m) => m[1]).join(' '),
    ]);
    assert.deepEqual(bunCommands.map(([field]) => field), ['install', 'installFallback', 'browser']);
    for (const [field, command] of bunCommands) {
      assert.match(command, BUN_COMMAND, field);
      assert.doesNotMatch(command, COMMAND_WORD, field);
    }
  });
});

describe('agent verification runner', () => {
  const node = runtimeOnPath('node');
  assert.ok(node, 'Node.js must be on PATH for the agent verification runner fixtures');
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'shiplight-bun-runner-'));
  after(() => rmSync(scratch, { recursive: true, force: true }));

  // Fake bun/npm/npx log their argv. The runner uses the selected runtime outside that fake PATH.
  const bin = path.join(scratch, 'bin');
  const log = path.join(scratch, 'calls.log');
  mkdirSync(bin);
  for (const tool of ['bun', 'npm', 'npx']) {
    writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${log}"\n`);
    chmodSync(path.join(bin, tool), 0o755);
  }

  function runRunner(
    name: string,
    files: Record<string, string>,
    {
      extraArgs = [] as string[],
      engine = 'printf "Status: PASS\\n" > {{report_path}}',
      env = {} as Record<string, string>,
      tools = bin,
      runtime = node,
    } = {},
  ) {
    const project = path.join(scratch, name);
    mkdirSync(path.join(project, 'tests/agent/demo/ui'), { recursive: true });
    for (const [file, content] of Object.entries(files)) writeFileSync(path.join(project, file), content);
    writeFileSync(path.join(project, 'tests/agent/demo/case.md'), '# demo\n');
    rmSync(log, { force: true });
    const run = spawnSync(
      runtime,
      [RUNNER, '--target', 'local', '--case', 'tests/agent/demo/case.md', '--engine-command-template', engine, ...extraArgs],
      { cwd: project, encoding: 'utf8', env: { ...process.env, ...env, PATH: `${tools}:/usr/bin:/bin` } },
    );
    let calls: string[] = [];
    try {
      calls = readFileSync(log, 'utf8').trim().split('\n');
    } catch {}
    return { status: run.status, stdout: run.stdout, stderr: run.stderr, calls };
  }

  it('Bun lockfile: bun install --frozen-lockfile and the Bun browser install, no npm', () => {
    const run = runRunner('bun-lock', { 'tests/agent/demo/ui/package.json': '{}', 'bun.lock': '' });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.calls, ['bun install --frozen-lockfile', 'bun run --bun playwright install chromium']);
  });

  it('packageManager bun@ in the UI project wins over a parent npm lockfile', () => {
    const run = runRunner('bun-field', {
      'package-lock.json': '{}',
      'tests/agent/demo/ui/package.json': '{"packageManager":"bun@1.4.4"}',
    });
    assert.deepEqual(run.calls, ['bun install --frozen-lockfile', 'bun run --bun playwright install chromium']);
  });

  it('npm project and no signal: npm ci and npx, as before', () => {
    for (const [name, files] of [
      ['npm-lock', { 'tests/agent/demo/ui/package.json': '{}', 'tests/agent/demo/ui/package-lock.json': '{}' }],
      ['no-signal', { 'tests/agent/demo/ui/package.json': '{}' }],
    ] as const) {
      assert.deepEqual(runRunner(name, files).calls, ['npm ci', 'npx playwright install chromium'], name);
    }
  });

  // Fake tools with bun but no npm/npx on PATH.
  const bunOnly = path.join(scratch, 'bun-only-bin');
  mkdirSync(bunOnly);
  writeFileSync(path.join(bunOnly, 'bun'), `#!/bin/sh\necho "bun $*" >> "${log}"\n`);
  chmodSync(path.join(bunOnly, 'bun'), 0o755);
  const conflict = {
    'tests/agent/demo/ui/package.json': '{}',
    'tests/agent/demo/ui/bun.lock': '',
    'tests/agent/demo/ui/package-lock.json': '{}',
  };

  it('no signal: Bun when npm is not on PATH', () => {
    const run = runRunner('no-npm', { 'tests/agent/demo/ui/package.json': '{}' }, { tools: bunOnly });
    assert.deepEqual(run.calls, ['bun install --frozen-lockfile', 'bun run --bun playwright install chromium']);
  });

  const realBun = runtimeOnPath('bun');
  it('no signal: Bun when the runner itself runs on Bun', { skip: realBun ? false : 'bun is not installed' }, () => {
    const run = runRunner('on-bun', { 'tests/agent/demo/ui/package.json': '{}' }, { runtime: realBun });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.calls, ['bun install --frozen-lockfile', 'bun run --bun playwright install chromium']);
  });

  it('a lockfile conflict on Bun still uses npm when npm is on PATH', { skip: realBun ? false : 'bun is not installed' }, () => {
    const run = runRunner('conflict-on-bun', conflict, { runtime: realBun });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.calls, ['npm ci', 'npx playwright install chromium']);
  });

  it('a lockfile conflict uses Bun when npm is not on PATH, and says so', () => {
    const run = runRunner('conflict-no-npm', conflict, { tools: bunOnly });
    assert.deepEqual(run.calls, ['bun install --frozen-lockfile', 'bun run --bun playwright install chromium']);
    assert.match(run.stderr, /several lockfile kinds .*using bun/);
  });

  it('a lockfile conflict keeps npm and names the lockfiles', () => {
    const run = runRunner('conflict', conflict);
    assert.deepEqual(run.calls, ['npm ci', 'npx playwright install chromium']);
    assert.match(run.stderr, /several lockfile kinds .*bun\.lock.*package-lock\.json.*using npm/);
  });

  it('accepts --project-name as runner.md documents, or AGENT_VERIFICATION_PROJECT_NAME', () => {
    // The engine passes only when the prompt and its environment both name the project.
    const engine =
      'grep -q "^Project: Demo App$" {{prompt_file}} && [ "$AGENT_VERIFICATION_PROJECT_NAME" = "Demo App" ] && printf "Status: PASS\\n" > {{report_path}}';
    const byFlag = runRunner('project-flag', {}, { extraArgs: ['--project-name', 'Demo App'], engine });
    assert.equal(byFlag.status, 0, byFlag.stderr);
    assert.match(byFlag.stdout, /^case: PASS/m);
    const byEnv = runRunner('project-env', {}, { engine, env: { AGENT_VERIFICATION_PROJECT_NAME: 'Demo App' } });
    assert.equal(byEnv.status, 0, byEnv.stderr);
    const without = runRunner('project-none', {}, { engine });
    assert.notEqual(without.status, 0, 'the check above is not vacuous');
  });
});
