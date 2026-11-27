#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ci_root="$repo_root/shiplight/references/ci"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# shellcheck disable=SC2016 # Markdown backticks are intentional literals.
grep -Fq '`references/ci/index.md`' "$repo_root/shiplight/SKILL.md" \
  || fail "Shiplight must route ci to references/ci/index.md"

for file in index.md github-hosted.md shiplight-hosted.md triage.md notifications.md; do
  test -f "$ci_root/$file" || fail "missing ci reference: $file"
done

index_lines="$(wc -l < "$ci_root/index.md")"
test "$index_lines" -le 120 \
  || fail "ci/index.md must stay at or below 120 lines (found $index_lines)"

grep -Fq '_shared/project-layout.md' "$ci_root/index.md" \
  || fail "ci/index.md must load the shared project layout"
grep -Fq '_shared/secrets.md' "$ci_root/index.md" \
  || fail "ci/index.md must load the shared secrets policy"
grep -Eiq 'inspect.*existing.*workflow|existing.*workflow.*inspect' "$ci_root/index.md" \
  || fail "ci/index.md must require inspection of existing workflows"
grep -Eq 'merge|preserve' "$ci_root/index.md" \
  || fail "ci/index.md must tell agents to preserve or merge existing workflows"
grep -Fq '## Final report' "$ci_root/index.md" \
  || fail "ci/index.md must define a final report"
grep -Fq 'repository root' "$ci_root/index.md" \
  || fail "ci/index.md must locate GitHub workflows from the repository root"
grep -Fq '.github/workflows/' "$repo_root/shiplight/references/_shared/project-layout.md" \
  || fail "the shared edit contract must permit CI workflow edits"
grep -Fq 'repository-root-relative' "$repo_root/shiplight/references/_shared/project-layout.md" \
  || fail "the shared layout must distinguish repository-root CI paths"
# shellcheck disable=SC2016 # Markdown backticks are intentional literals.
if grep -Fq 'per `ci.md`' "$repo_root/shiplight/SKILL.md"; then
  fail "Shiplight must not retain the old ci.md reference"
fi

test -f "$ci_root/assets/ci-autofix.yml" || fail "missing autofix asset"
test ! -e "$ci_root/assets/ci-failure-triage.yml" || fail "obsolete triage asset"
bun --no-env-file test --isolate "$repo_root/tests/autofix-guide.test.ts"

asset_count=0
while IFS= read -r workflow; do
  if command -v actionlint >/dev/null 2>&1; then
    # Older actionlint builds can deadlock before ShellCheck reads the script.
    bun --no-env-file --no-install -e '
      import { spawnSync } from "node:child_process";
      const args = process.argv.slice(1);
      const result = spawnSync("actionlint", args, { stdio: "inherit", timeout: 20_000, killSignal: "SIGKILL" });
      if (result.error?.code === "ETIMEDOUT") {
        console.error("actionlint timed out on " + args.at(-1) + ". Use the revision pinned in the regression workflow.");
      } else if (result.error) {
        console.error(result.error.message);
      }
      process.exitCode = result.status ?? 1;
    ' -- -config-file "$repo_root/.github/actionlint.yaml" "$workflow"
  fi
  asset_count=$((asset_count + 1))
done < <(find "$ci_root/assets" -type f \( -name '*.yml' -o -name '*.yaml' \) | sort)

test "$asset_count" -ge 3 \
  || fail "expected at least three complete CI workflow assets"

echo "PASS: Shiplight CI references and workflow assets"
