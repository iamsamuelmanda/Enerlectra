#!/usr/bin/env bash
# Build a brand-new Supabase on this machine from supabase/v2/migrations, for one test run.
#   start.sh <empty work directory> <file to write the local keys to> [deliberate fault]
# A deliberate fault removes one protection, to prove that the signed-in tests notice.
set -euo pipefail
work="${1:?work directory}"; keys="${2:?key file}"; fault="${3:-none}"
here="$(cd "$(dirname "$0")" && pwd)"; repo="$(cd "$here/../../.." && pwd)"
[[ -z "${SUPABASE_ACCESS_TOKEN:-}${SUPABASE_DB_PASSWORD:-}${SUPABASE_PROJECT_ID:-}" ]] || { echo 'This stack never uses hosted project credentials.' >&2; exit 1; }
[[ ! -e "$work/supabase" ]] || { echo 'The work directory must be new: every run gets its own database.' >&2; exit 1; }
export SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io DO_NOT_TRACK=1
mkdir -p "$work/supabase/migrations" "$work/supabase/.temp"
cp "$here/config.jsonc" "$work/supabase/config.jsonc"
cp "$repo"/supabase/v2/migrations/*.sql "$work/supabase/migrations/"
printf 17.6.1.063 > "$work/supabase/.temp/postgres-version"
printf v14.5 > "$work/supabase/.temp/rest-version"

# Fetch the exact reviewed images first; a tag that now points elsewhere stops the run.
pull() { docker pull -q "$1@$2" >/dev/null && docker tag "$1@$2" "$1"; }
pids=()
while read -r image digest; do pull "$image" "$digest" & pids+=("$!"); done < "$here/images.lock"
for pid in "${pids[@]}"; do wait "$pid" || { echo 'A pinned test image could not be fetched.' >&2; exit 1; }; done

cd "$work"
"$here/node_modules/.bin/supabase" start -x studio,edge-runtime,logflare,vector,imgproxy,postgres-meta,mailpit,supavisor > "$work/start.log" 2>&1 \
  || { echo 'The throwaway database did not start:' >&2; grep -v 'KEY' "$work/start.log" | tail -25 >&2; exit 1; }
db=supabase_db_enerlectra-isolated
sql() { docker exec "$db" psql -U postgres -v ON_ERROR_STOP=1 -Atc "$1"; }

# Only the reviewed images may be running.
while read -r image; do
  grep -q "^${image#docker.io/} " "$here/images.lock" || { echo "Unreviewed image in the test stack: $image" >&2; exit 1; }
done < <(docker ps --filter name=enerlectra-isolated --format '{{.Image}}')

expected="$(ls "$repo"/supabase/v2/migrations/*.sql | wc -l | tr -d ' ')"
applied="$(sql 'select count(*) from supabase_migrations.schema_migrations')"
[[ "$applied" == "$expected" ]] || { echo "Applied $applied of $expected migrations." >&2; exit 1; }
[[ "$(sql 'select count(*) from public.organizations')" == 0 && "$(sql 'select count(*) from auth.users')" == 0 ]] || { echo 'The test database is not empty.' >&2; exit 1; }
open="$(sql "select string_agg(distinct table_schema||'.'||table_name, ', ') from information_schema.role_table_grants where grantee in ('anon','PUBLIC') and table_schema in ('public','private')")"
[[ -z "$open" ]] || { echo "Visitors who are not signed in hold permissions on: $open" >&2; exit 1; }

case "$fault" in
  none) ;;
  tenant-isolation) sql 'alter table public.customers disable row level security' >/dev/null ;;
  action-integrity) sql 'drop trigger actions_enforce_integrity on public.actions' >/dev/null ;;
  anonymous-access) sql 'grant select on public.customers to anon' >/dev/null ;;
  *) echo "Unknown fault $fault" >&2; exit 1 ;;
esac

# Ask for a fixed format: what "start" prints differs between machines.
( umask 077; "$here/node_modules/.bin/supabase" status -o json 2>/dev/null | node -e '
  const s = JSON.parse(require("fs").readFileSync(0, "utf8"));
  if (s.API_URL !== "http://127.0.0.1:54321") throw new Error("Unexpected address for the test database.");
  if (!s.PUBLISHABLE_KEY || !s.SECRET_KEY) throw new Error("The test database gave no local keys.");
  process.stdout.write(`SUPABASE_TEST_ANON_KEY=${s.PUBLISHABLE_KEY}\nSUPABASE_TEST_SERVICE_ROLE_KEY=${s.SECRET_KEY}\n`);
' > "$keys" )
echo "Throwaway test database ready: $applied migrations, no data, fault: $fault."
