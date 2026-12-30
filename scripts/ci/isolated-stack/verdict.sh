#!/usr/bin/env bash
# Judge one run of the signed-in tests.  verdict.sh <fault> <exit code> <log>
# Without a fault every test must pass. With one, the run must fail, and for the reason that fault was planted.
set -euo pipefail
fault="$1"; code="$2"; log="$3"
case "$fault" in
  none)
    [[ "$code" == 0 ]] || { echo "The signed-in tests failed (exit $code)." >&2; exit 1; }
    grep -q '^Signed-in acceptance (isolated) completed for exact commit' "$log"
    echo 'Every signed-in test passed.'; exit 0 ;;
  tenant-isolation) reason='DETECTOR: a suspended actor must not observe tenant customer records' ;;
  action-integrity) reason='not ok [0-9]+ - check 5 ' ;;
  anonymous-access) reason='anonymous GET on customers was not refused' ;;
  *) echo "Unknown fault $fault" >&2; exit 1 ;;
esac
[[ "$code" != 0 ]] || { echo "The signed-in tests passed although $fault was broken." >&2; exit 1; }
grep -qE "$reason" "$log" || { echo "The run failed, but not because $fault was broken." >&2; exit 1; }
echo "The signed-in tests caught the deliberate fault: $fault."
