#!/usr/bin/env bash
# Buffers each deploy command in the run's temporary directory. Callers pass only arguments safe to
# print and supply credentials through the environment.

capture_log() {
  local name="$1" line
  while IFS= read -r line || [ -n "${line}" ]; do
    if [[ ${line} =~ ^[[:space:]]*::add-mask:: ]]; then
      # Register masks before any buffered output can be replayed.
      [ "${GITHUB_ACTIONS:-}" != true ] || printf '%s\n' "${line}" >&2
    elif [[ ${line} =~ ^[[:space:]]*::warning([[:space:]][^:]*)?:: ]]; then
      printf '%s\n' "${line}" >&2
    else
      printf '[%s] %s\n' "${name}" "${line}"
    fi
  done
}

capture_command() {
  local name="$1" started="$SECONDS" status=0
  shift
  local log="${DEPLOY_LOG_DIR}/${name}.log" command
  printf -v command ' %q' "${@/#"${REPO_ROOT}/"/}"
  printf '[%s] $%s\n' "${name}" "${command}" >&2
  "$@" 2>&1 | { trap '' INT; capture_log "${name}"; } > "${log}" || status=$?
  if [ "${status}" = 0 ]; then
    printf '[%s] succeeded (%ss)\n' "${name}" "$((SECONDS - started))" >&2
    rm -f "${log}"
  else
    printf '[%s] failed (exit %s, %ss)\n' "${name}" "${status}" "$((SECONDS - started))" >&2
  fi
  return "${status}"
}

show_log() {
  local log="${DEPLOY_LOG_DIR}/$1.log"
  [ -f "${log}" ] || return 0
  [ "${GITHUB_ACTIONS:-}" != true ] || printf '::group::%s output\n' "$1" >&2
  cat "${log}" >&2
  [ "${GITHUB_ACTIONS:-}" != true ] || printf '::endgroup::\n' >&2
}

run_logged() {
  local status=0
  capture_command "$@" || status=$?
  [ "${status}" = 0 ] || show_log "$1"
  return "${status}"
}
