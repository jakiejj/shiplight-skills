#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
skill="$repo_root/shiplight/SKILL.md"
test_auth="$repo_root/shiplight/references/setup-test-auth.md"

test -f "$test_auth" || {
  echo "FAIL: setup-test-auth reference is missing" >&2
  exit 1
}

grep -Fq '| `setup-test-auth` |' "$skill" || {
  echo "FAIL: setup-test-auth is not a canonical routed subcommand" >&2
  exit 1
}

if grep -Fq '| `auth` |' "$skill"; then
  echo "FAIL: ambiguous auth subcommand is still canonical" >&2
  exit 1
fi

grep -Fq 'application under test' "$test_auth" || {
  echo "FAIL: setup-test-auth does not identify the authentication target" >&2
  exit 1
}

grep -Fq 'does not create or configure a Shiplight API token' "$test_auth" || {
  echo "FAIL: setup-test-auth does not exclude Shiplight API-token setup" >&2
  exit 1
}

grep -Fq 'npx shiplight setup-api-token' "$repo_root/shiplight/references/init.md" || {
  echo "FAIL: init does not use the canonical API-token command" >&2
  exit 1
}

grep -Eq 'device-auth session (is|is not|does not remain).*not persisted|does not persist.*device-auth session' \
  "$repo_root/shiplight/references/init.md" || {
  echo "FAIL: init does not explain that the device-auth session is not persisted" >&2
  exit 1
}

grep -Fq 'remove `SHIPLIGHT_API_TOKEN` from `.env`' \
  "$repo_root/shiplight/references/cloud/index.md" || {
  echo "FAIL: cloud does not explain how to stop using a token locally" >&2
  exit 1
}

# The backend host is per deployment and has no default: these references read
# SHIPLIGHT_API_URL and SHIPLIGHT_WEB_URL from the shell or .env, and stop when
# neither has them. The URL variables never get a literal default, and a Shiplight
# host may appear only on the line that names the public service.
cloud="$repo_root/shiplight/references/cloud/index.md"
support="$repo_root/shiplight/references/support.md"
init="$repo_root/shiplight/references/init.md"
host_references=("$cloud" "$support" "$init")
for reference in "${host_references[@]}"; do
  name=${reference#"$repo_root"/}
  if grep -nE '\$\{SHIPLIGHT_(API|WEB)_URL:?[-=][^$}]|SHIPLIGHT_(API|WEB)_URL=["'\'']?https?:' "$reference" >&2; then
    echo "FAIL: $name gives SHIPLIGHT_API_URL or SHIPLIGHT_WEB_URL a default host" >&2
    exit 1
  fi
  if grep -nE '[[:alnum:]-]+\.shiplight\.ai' "$reference" | grep -v 'public service' >&2; then
    echo "FAIL: $name names a Shiplight host outside its public-service note" >&2
    exit 1
  fi
done

# Run each Setup snippet (support carries a copy of cloud's). A value already in the
# shell wins over .env, .env is read as text (a command in it must not run), and with
# no URL the snippet stops instead of picking a host. As a backstop it drops a token
# without the shp_ prefix that is bound for a Shiplight host; a shp_ token never
# picks the host.
setup_references=("$cloud" "$support")
project=$(mktemp -d "${TMPDIR:-/tmp}/shiplight-cloud-setup.XXXXXX")
trap 'rm -rf "$project"' EXIT
run_setup() { # $1: .env content ("" = no .env), then VAR=value pairs set in the shell
  local dotenv_content=$1
  shift
  rm -f "$project/.env"
  if [ -n "$dotenv_content" ]; then printf '%b' "$dotenv_content" > "$project/.env"; fi
  (cd "$project" && env -u SHIPLIGHT_API_URL -u SHIPLIGHT_API_TOKEN -u SHIPLIGHT_WEB_URL "$@" \
    bash -c "$setup_snippet"'
    printf "%s|%s|%s|%s" "$?" "${SHIPLIGHT_API_URL:-}" "${SHIPLIGHT_API_TOKEN:-}" "${SHIPLIGHT_WEB_URL:-}"' \
    2>"$project/stderr")
}
check_setup() { # $1: .env content, $2: expected "status|URL|token|web URL", then shell VAR=value pairs
  local dotenv_content=$1 expected=$2 resolved
  shift 2
  resolved=$(run_setup "$dotenv_content" "$@")
  [ "$resolved" = "$expected" ] || {
    echo "FAIL: $setup_name Setup resolves '$resolved' (shell: $*; .env '$dotenv_content'), expected '$expected'" >&2
    exit 1
  }
}
check_setup_says() { # $1: text the last run must print to stderr
  grep -Fq "$1" "$project/stderr" || {
    echo "FAIL: $setup_name Setup stops without saying '$1'" >&2
    exit 1
  }
}
dotenv='SHIPLIGHT_API_URL=https://dotenv.example\nSHIPLIGHT_API_TOKEN=dotenv-token\nSHIPLIGHT_WEB_URL=https://web.dotenv.example\n'
for reference in "${setup_references[@]}"; do
  setup_name=${reference#"$repo_root"/shiplight/references/}
  setup_snippet=$(awk '/^## Setup/ { setup = 1 }
    setup && /^```bash$/ { in_block = 1; next }
    in_block && /^```$/ { exit }
    in_block' "$reference")
  test -n "$setup_snippet" || {
    echo "FAIL: $setup_name Setup has no bash snippet" >&2
    exit 1
  }
  check_setup "$dotenv" '0|https://shell.example|shell-token|https://web.shell.example' \
    SHIPLIGHT_API_URL=https://shell.example SHIPLIGHT_API_TOKEN=shell-token SHIPLIGHT_WEB_URL=https://web.shell.example
  check_setup "$dotenv" '0|https://shell.example|dotenv-token|https://web.dotenv.example' SHIPLIGHT_API_URL=https://shell.example
  check_setup "$dotenv" '0|https://dotenv.example|shell-token|https://web.dotenv.example' SHIPLIGHT_API_TOKEN=shell-token
  check_setup "$dotenv" '0|https://dotenv.example|dotenv-token|https://web.dotenv.example'
  check_setup "" '0|https://shell.example|shell-token|' SHIPLIGHT_API_URL=https://shell.example SHIPLIGHT_API_TOKEN=shell-token
  # No URL in the shell or .env: no default host, not even for a shp_ token.
  check_setup "" '1|||'
  check_setup_says 'SHIPLIGHT_API_URL is not set'
  check_setup 'SHIPLIGHT_API_TOKEN=shp_pat_dotenv\n' '1||shp_pat_dotenv|'
  check_setup_says 'SHIPLIGHT_API_URL is not set'
  # Backstop: a token without the shp_ prefix is never sent to a Shiplight host,
  # however the URL spells that host (letter case, user, port, path or query, trailing dot).
  for shiplight_url in https://api.shiplight.ai HTTPS://API.SHIPLIGHT.AI 'https://me@Shiplight.ai:443/v1' \
    'https://api.shiplight.ai./' 'https://api.shiplight.ai?x=1'; do
    check_setup "" "1|$shiplight_url||" SHIPLIGHT_API_URL="$shiplight_url" SHIPLIGHT_API_TOKEN=ent_secret
    check_setup_says 'Not sending a non-shp_ token'
  done
  check_setup 'SHIPLIGHT_API_URL=https://staging.shiplight.ai/\nSHIPLIGHT_API_TOKEN=ent_secret\n' '1|https://staging.shiplight.ai/||'
  check_setup "" '0|https://api.shiplight.ai|shp_pat_x|' SHIPLIGHT_API_URL=https://api.shiplight.ai SHIPLIGHT_API_TOKEN=shp_pat_x
  # Only the host counts: shiplight.ai anywhere else in the URL leaves the token alone.
  for other_url in https://backend.example https://backend.example/shiplight.ai/ \
    https://shiplight.ai.backend.example https://notshiplight.ai; do
    check_setup "" "0|$other_url|ent_x|" SHIPLIGHT_API_URL="$other_url" SHIPLIGHT_API_TOKEN=ent_x
  done
  # dotenv syntax: export, spaces around =, quotes, CRLF, a trailing comment; the last line wins.
  check_setup 'SHIPLIGHT_API_URL=https://old.example\r\nexport SHIPLIGHT_API_URL = "https://quoted.example" # staging\r\nSHIPLIGHT_API_TOKEN='\''quoted-token'\''\r\n' \
    '0|https://quoted.example|quoted-token|'
  check_setup 'touch dotenv-was-run\nSHIPLIGHT_API_URL=https://dotenv.example\n' '0|https://dotenv.example||'
  test ! -e "$project/dotenv-was-run" || {
    echo "FAIL: $setup_name Setup runs .env as shell code" >&2
    exit 1
  }
done

# Scan every Nova-shaped host rather than only the two former production names.
# The two staging hosts remain the active staging targets; reject any other Nova
# host as well as the retired commands.
if grep -rEoh 'nova[[:alnum:]-]*\.shiplight\.ai|shiplight login|/shiplight auth|shiplight logout|session\.json' \
  "$repo_root/shiplight" "$repo_root/README.md" \
  | grep -Ev '^(nova-staging\.shiplight\.ai|nova-admin-staging\.shiplight\.ai)$' >/dev/null; then
  echo "FAIL: stale host, command, or persisted-session reference remains" >&2
  exit 1
fi

echo "PASS: Shiplight test-auth and API-token commands are distinct"
