#!/usr/bin/env bash
# Runs CI on a CI3 build instance (an EC2 spot instance running ./bootstrap.sh in the devbox image), as the CI3
# workflow does (.github/workflows/ci3.yml), or from a developer machine with AWS credentials. Trimmed from
# aztec-node's ci.sh.
"$(git rev-parse --show-toplevel)/bootstrap.sh" init || exit 1
source "$(git rev-parse --show-toplevel)/ci3/source"

cmd=${1:-}
[ -n "$cmd" ] && shift
arch=${ARCH:-$(arch)}
BRANCH=${BRANCH:-$(git rev-parse --abbrev-ref HEAD)}

# Tokens passed into the build container out of the logged command: the private vendor/oxide submodule's, a
# developer's GitHub token, which fetches the v5 bundle when no workflow's GITHUB_TOKEN does (ci-full), and the
# CI3_EVENT_* settings with the run id and attempt, for the ci.test record of each test.
export CI3_PASS_ENV="OXIDE_PAT GH_TOKEN CI3_EVENT_ENDPOINT CI3_EVENT_TOKEN CI3_EVENT_PROJECT GITHUB_RUN_ID GITHUB_RUN_ATTEMPT ${CI3_PASS_ENV:-}"

function print_usage {
  echo "usage: $(basename "$0") <cmd>"
  echo "  fast   Spin up an EC2 instance and run ./bootstrap.sh ci-fast."
  echo "  full   Spin up an EC2 instance and run ./bootstrap.sh ci-full."
  echo "  kill   Terminate the running build instances matching the filter tokens (default: the current branch)."
  echo "  help   This message."
}

# Running build instances as: <Name>\t<InstanceId>\t<PublicIp>\t<LaunchTime>
function list_build_instances {
  aws ec2 describe-instances \
    --region us-east-2 \
    --filters "Name=tag:Group,Values=build-instance" "Name=instance-state-name,Values=running" \
    --query "Reservations[].Instances[].[Tags[?Key=='Name']|[0].Value, InstanceId, PublicIpAddress, LaunchTime]" \
    --output text
}

# The running build instances whose Name holds every filter token (case-insensitive); the current branch's by default.
function filter_build_instances {
  local filters=("$@") rows f
  [ "${#filters[@]}" -eq 0 ] && filters=("$(aws_instance_name "$BRANCH" "$arch")")
  rows=$(list_build_instances)
  for f in "${filters[@]}"; do
    f=$(printf '%s' "$f" | tr -c 'a-zA-Z0-9-' '_')
    rows=$(printf '%s\n' "$rows" | awk -v p="$f" 'index(tolower($1), tolower(p))')
  done
  printf '%s\n' "$rows" | sed '/^$/d'
}

# Jobs in the CI dashboard are grouped on one line by RUN_ID.
export RUN_ID=${RUN_ID:-$(date +%s%3N)}

# One build instance running ./bootstrap.sh <mode>, its log under the run's.
function run_on_instance {
  local mode=$1
  # The dashboard section: the default branch's own (main), a mainline branch's (v6, ...), "tags" for a release, else
  # "prs" (ci3's ci_dashboard_section), as aztec-node's ci.sh files its runs.
  export CI_DASHBOARD=${CI_DASHBOARD:-$(ci_dashboard_section)}
  export DENOISE=1 DENOISE_WIDTH=32
  # The build instance's size: 64 vCPUs, else 96 when spot's capacity favours it, not CI3's default 192 or 128. Not 32:
  # CI3 runs a test per vCPU, and at 32 a run's slow tests queue for minutes.
  # A run keeps a fraction of them busy; its wall time is the build chain's and the slowest tests'.
  export CPUS=${CPUS:-64,96}
  PARENT_LOG_ID=$RUN_ID JOB_ID=x-$mode INSTANCE_POSTFIX=x-$mode \
    DENOISE_DISPLAY_NAME="bootstrap_ec2 './bootstrap.sh ci-$mode'" \
    denoise "bootstrap_ec2 './bootstrap.sh ci-$mode' 2>&1 | add_timestamps" | DUP=1 cache_log "CI run" $RUN_ID
}

case "$cmd" in
  fast | full)
    [ "$cmd" = full ] && export CI_FULL=1
    run_on_instance "$cmd"
    ;;
  kill)
    kill_rows=$(filter_build_instances "$@")
    if [ -z "$kill_rows" ]; then
      echo "No running build instance matches: ${*:-$BRANCH}"
      exit 0
    fi
    echo "Terminating:"
    printf '%s\n' "$kill_rows" | awk '{print "  " $1 " (" $2 ")"}'
    printf '%s\n' "$kill_rows" | awk '{print $2}' |
      xargs aws ec2 terminate-instances --region us-east-2 --instance-ids >/dev/null
    ;;
  help | "")
    print_usage
    ;;
  *)
    echo "Unknown command: $cmd, see ./ci.sh help"
    exit 1
    ;;
esac
