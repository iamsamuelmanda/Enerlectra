#!/usr/bin/env bash
# The last word on a release.  release-verdict.sh <isolated result> <scope result> <hosted: required|not-needed> <hosted result>
# A skipped check never counts as a passed one, unless the scope check itself said it was not needed.
set -euo pipefail
isolated="$1" scope="$2" hosted="$3" result="$4"
[[ "$isolated" == success ]] || { echo "The signed-in tests on throwaway databases did not pass ($isolated)." >&2; exit 1; }
[[ "$scope" == success ]] || { echo "It is not known whether this release needs the hosted check ($scope)." >&2; exit 1; }
case "$hosted:$result" in
  required:success) echo 'Clear to release: signed-in tests and the hosted Peekaboo check passed.' ;;
  not-needed:skipped) echo 'Clear to release: signed-in tests passed; only screens, documents or tests changed.' ;;
  *) echo "The hosted Peekaboo check was $hosted but its result was $result." >&2; exit 1 ;;
esac
