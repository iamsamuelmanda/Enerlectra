#!/bin/sh
# Map committed application source only. Never scan the CI workspace or local data.
set -eu
repo="$(git rev-parse --show-toplevel)"
sha="$(git rev-parse HEAD)"
if [ -n "${CI_COMMIT_SHA:-}" ] && [ "$sha" != "$CI_COMMIT_SHA" ]; then
  echo "Graphify: working-tree commit does not match CI_COMMIT_SHA" >&2
  exit 1
fi
graphify="$(command -v graphify)"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/source" "$scratch/home"
git -C "$repo" archive --format=tar "$sha" -- server/src client/src enerlectra-core/src > "$scratch/source.tar"
tar -xf "$scratch/source.tar" -C "$scratch/source"
(
  cd "$scratch/source"
  env -i PATH="$PATH" HOME="$scratch/home" GRAPHIFY_BACKEND=none GRAPHIFY_QUERY_LOG_DISABLE=1 \
    "$graphify" extract . --code-only --no-cluster
)
out="$repo/.ci-graphify"
mkdir -p "$out"
test -s "$scratch/source/graphify-out/graph.json"
cp "$scratch/source/graphify-out/graph.json" "$out/graph.json"
printf '%s\n' "$sha" > "$out/commit.txt"
