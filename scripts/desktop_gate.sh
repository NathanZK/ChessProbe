#!/usr/bin/env bash
# Desktop Gate: every job that the change detection said must run did, and succeeded; the others were skipped.
# Inputs (environment): CHANGES, SHELL_FILTER/SHELL_RESULT, STAGED_FILTER/STAGED_RESULT, PACKAGE_FILTER/PACKAGE_RESULT,
# APP_FILTER, DEPENDENCIES_RESULT. A missing or non-boolean filter fails.
set -u
fail() { echo "::error::$1"; exit 1; }
echo "changes=${CHANGES:-} shell=${SHELL_FILTER:-}/${SHELL_RESULT:-} staged=${STAGED_FILTER:-}/${STAGED_RESULT:-} package=${PACKAGE_FILTER:-}/${PACKAGE_RESULT:-}"
[ "${CHANGES:-}" = "success" ] || fail "Change detection did not succeed."
check() { # name filter result: success when the filter is true, skipped when it is false, anything else fails
  case "$2:$3" in true:success | false:skipped) ;; *) fail "$1 was '$3' with filter '$2'." ;; esac
}
check shell "${SHELL_FILTER:-}" "${SHELL_RESULT:-}"
check staged-package "${STAGED_FILTER:-}" "${STAGED_RESULT:-}"
check packaged-app "${PACKAGE_FILTER:-}" "${PACKAGE_RESULT:-}"
# A packaging change is never validated by the lighter job alone, and the two never both run.
[ "${PACKAGE_FILTER:-}" = "true" ] && [ "${STAGED_FILTER:-}" = "true" ] && fail "Both package tiers selected."
case "${APP_FILTER:-}" in true | false) ;; *) fail "The app filter was '${APP_FILTER:-}'." ;; esac
[ "${APP_FILTER:-}" = "true" ] && [ "${PACKAGE_FILTER:-}" != "true" ] && [ "${STAGED_FILTER:-}" != "true" ] && fail "An app change selected no package validation."
[ "${PACKAGE_FILTER:-}" = "true" ] && [ "${APP_FILTER:-}" != "true" ] && fail "A packaging change must also be an app change."
[ "${DEPENDENCIES_RESULT:-}" = "success" ] || fail "The dependency check was '${DEPENDENCIES_RESULT:-}'."
echo "Desktop Gate passed."
