# Shiplight Agent Skills

AI-powered test automation for your coding agent — ship with confidence by letting it verify, test, review, and fix autonomously.

Single source of truth for every agent (Claude Code, Cursor, Codex, and [40+ more](https://github.com/vercel-labs/skills#supported-agents)). Install with [`skills`](https://www.npmjs.com/package/skills) and the MCP server with [`add-mcp`](https://www.npmjs.com/package/add-mcp).

> **v2** ships everything as a **single `/shiplight` skill** with subcommands, instead of many top-level slash commands. You invoke `/shiplight <subcommand>` (e.g. `/shiplight verify`), and the skill routes to the right workflow. Natural phrasing works too — `/shiplight screenshot the change` resolves to `verify`.

## Prerequisite

All subcommands depend on the [Shiplight MCP server](https://www.shiplight.ai) for browser control. Install it once for your agent (see [Install](#install) below), or run:

```bash
npx add-mcp "npx -y @shiplightai/mcp@latest" -n shiplight --env PWDEBUG=console
```

With Bun (see [Bun](#bun) below):

```bash
bunx --bun add-mcp "bunx --bun --package @shiplightai/mcp@latest shiplight-mcp" -n shiplight --env PWDEBUG=console
```

Test authoring — scaffolding, the YAML language spec, validation, and running
tests — comes from the project’s CLI, either `shiplight` or `shiplightai`, installed into the test project
by `/shiplight init`. The split is deliberate: the spec that defines a test and
the transpiler that runs it ship in the same package at the same version, so
they cannot disagree about what your YAML means.

The skill prefers `shiplight` when both CLI packages are installed. Existing
projects with only `shiplightai` continue to use it. For new projects,
`/shiplight init` uses the OSS `shiplight` package.

## Usage

One entry point routes to every workflow:

```
/shiplight <subcommand> [context]
```

- `/shiplight` alone (or `/shiplight help`) shows the menu.
- `/shiplight help <subcommand>` explains a subcommand without running it.
- Subcommands match natural phrasing, so you don't need the exact token — `/shiplight set up tests for my app` → `cover`, `/shiplight show failing tests` → `cloud`.

Authentication uses two deliberately distinct commands: `/shiplight
setup-test-auth` configures login for the application under test, while `npx
shiplight setup-api-token` authenticates with Shiplight and writes
`SHIPLIGHT_API_TOKEN` to the test project's `.env` (`bun run --bun shiplight
setup-api-token` in a Bun project).

## Subcommands

### Setup

| Subcommand | Purpose |
|------------|---------|
| `init` | Scaffold a Shiplight test project and write `specs/context.md` |
| `setup-test-auth` | Configure login for the application under test and save reusable browser/Playwright state |
| `update` | Refresh installed Shiplight skills and the selected CLI |

### Author

| Subcommand | Purpose |
|------------|---------|
| `create-yaml-tests` | Implement deterministic YAML E2E tests from a spec — plan, scaffold, and write by walking through the app |
| `create-agent-verification` | Create a reusable verification that drives a full user journey and judges the state behind it (API, DB, logs) in one artifact — for smoke-testing core journeys before a release |
| `cover` | Decide the test format and effort, plan, drive the producers, and report what was tested and by what type |

### Maintain

| Subcommand | Purpose |
|------------|---------|
| `fix` | Reproduce failing or drifted tests, diagnose root causes, repair the YAML, and report app bugs |

### Check

| Subcommand | Purpose |
|------------|---------|
| `verify` | Visually confirm UI changes in the browser during local development |

### Review

`review` is a single entry point that triages your app and runs the right domain reviews, or jump straight to one with `/shiplight review <domain>` (e.g. `/shiplight review security`).

| Subcommand | Purpose |
|------------|---------|
| `review` | App-quality review across domains: **security** (OWASP, auth, injection, access control, supply chain), **privacy** (PII, consent, tracking, data flows, user rights), **compliance** (HIPAA, SOC 2, PCI-DSS, GDPR), **design** (visual, responsive, accessibility, typography, i18n), **resilience** (error handling, degradation, edge states, API contracts), **performance** (Core Web Vitals, bundles, runtime), **SEO** (meta, structured data, crawlability), **GEO** (AI citation readiness, llms.txt, entity clarity) |

### Ship

| Subcommand | Purpose |
|------------|---------|
| `ci` | Wire CI workflows and the failure-triage pipeline |
| `cloud` | Read Shiplight Cloud results — runs, failing/flaky tests, artifacts, and analytics (health summary, trends, rankings, failure attribution) (subscription required) |

### Help

| Subcommand | Purpose |
|------------|---------|
| `help` | List subcommands, or `help <subcommand>` for details — never executes |

## License and usage reporting

Contact [Shiplight](https://www.shiplight.ai) for licensing terms. Trial and
license status are shown as a usage notice.

### Usage reporting

Every subcommand first runs `shiplight/scripts/usage`, which counts the use per install
to measure the free trial. Free use requires usage reporting.

- **What is sent:** one `skill_used` event per use, with the subcommand name (never
  the text after it), the skills version, whether a license key is set, the OS,
  CPU architecture and Node version, the runtime it ran on (`runtime`:
  `bun <version>` or `node <version>`), and an anonymous install id. The id is the
  same one the `shiplightai` CLI and MCP server report: a one-way SHA-256 of
  hostname, username, OS and architecture, so the raw values never leave the
  machine. No IP address or location is recorded. The first event records when
  the install first used the skills; the telemetry service uses that to decide
  whether the trial has ended, and the script asks it, once per use, for that
  answer. Nothing is stored on your machine.
- **Where:** the collector named in `shiplight/license.json` (`collector`), which
  is the CLI's telemetry collector. `SHIPLIGHT_TELEMETRY_HOST` redirects it, as
  it does for the CLI.
- **Turning it off:** `SHIPLIGHT_TELEMETRY=0` or `DO_NOT_TRACK=1`, the same
  switches as the CLI. Then the script makes no network call at all. Using the
  skills with reporting off needs a license: until you set one, each use shows
  the neutral line from `license.json`.
- **Your install id:** `node <skill directory>/shiplight/scripts/usage --install-id`
  prints it (the `shiplight` skill's folder, e.g. `.claude/skills/shiplight`;
  `bun` in place of `node` works too) and
  sends nothing. Give it to us to have your trial extended; the extension is made
  in the telemetry service, with no update on your side.
- **A license key:** set `SHIPLIGHT_SKILLS_LICENSE` to your key and the line goes
  away. The key is not verified; with telemetry on, the event still says that a
  key is set.

The script never fails a subcommand and returns within 2 seconds: if the collector
is slow or unreachable, the subcommand runs and the neutral line shows.

## Install

### Claude Code

```bash
npx -y skills add jakiejj/shiplight-skills -a claude-code -y && \
npx -y add-mcp "npx -y @shiplightai/mcp@latest" -n shiplight --env PWDEBUG=console -a claude-code -y
```

### Cursor

```bash
npx -y skills add jakiejj/shiplight-skills -a cursor -y && \
npx -y add-mcp "npx -y @shiplightai/mcp@latest" -n shiplight --env PWDEBUG=console -a cursor -y
```

Cursor disables newly-added MCP servers by default. Enable it: **Cursor → Settings… → Cursor Settings → Tools & MCPs → Installed MCP Servers → shiplight (Disabled)** — toggle the switch to enable.

### Codex

```bash
npx -y skills add jakiejj/shiplight-skills -a codex -y && \
npx -y add-mcp "npx -y @shiplightai/mcp@latest" -n shiplight --env PWDEBUG=console -a codex -y
```

### Any other agent

Pick from [supported agents](https://github.com/vercel-labs/skills#supported-agents) and swap the `-a` flag. Use `--all` to install to every detected agent, or `-g` for a user-level (global) install.

```bash
npx skills add jakiejj/shiplight-skills --all
```

Restart your agent after installing.

### Bun

In a Bun project, as the skill's
[package-manager rule](shiplight/references/_shared/package-manager.md) decides
it, the skills give Bun commands only. Use a CLI release that supports Bun. Install with:

```bash
bunx --bun skills@latest add jakiejj/shiplight-skills -a claude-code -y && \
bunx --bun add-mcp "bunx --bun --package @shiplightai/mcp@latest shiplight-mcp" -n shiplight --env PWDEBUG=console -a claude-code -y
```

Swap `-a` for other agents, as above. `--bun` runs the tools on Bun even when
Node is installed.

## Update

```bash
npx skills update
```

Shiplight also runs an opportunistic daily update check. On a subcommand invocation, the skill uses `.shiplight-agent-skills-last-update` as a project-local attempt timestamp. On first use, if the file does not exist yet, the agent creates it and skips the update so a newly installed project does not pay for a second install. After that, the agent runs `npx -y skills@latest update -y` at most once every 24 hours. Treat this file as local cache and do not commit it. In a Bun project the refresh uses `bunx --bun skills@latest update -y`.

The CLI check compares the selected project's package with its latest release.
The skill prefers `shiplight` and uses `shiplightai` for projects that have only
that package. It offers an update when one is available. Run `/shiplight update`
to update the selected package and see the version change. Commit the changed
manifest and lockfile with the project so CI installs the same release.

## Links

- [Shiplight](https://www.shiplight.ai)
- [Documentation](https://docs.shiplight.ai/getting-started/quick-start.html)
- [`skills` CLI](https://github.com/vercel-labs/skills)
- [`add-mcp` CLI](https://github.com/neondatabase/add-mcp)
</content>
</invoke>
