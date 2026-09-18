// Run: .github/scripts/campaign-facts.sh test
// Readiness, activation and verification: in-process helpers and the real CLI against a fake
// `aws`, plus tf-apply.sh phase runs against a fake `terraform` and a fake launcher.
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { ADOPTION_TFVARS } from "./campaign-facts-adopt.mts"
import {
  confirmPaused,
  isScheduledPayload,
  readiness,
  scheduleIdentity,
  verify,
  workerConfig,
} from "./campaign-facts-rollout.mts"
import { CommandFailure } from "./campaign-facts-command.mts"
import { sandbox, sh, withEnv } from "./campaign-facts-test-support.mts"

const scripts = import.meta.dirname
const launcher = join(scripts, "campaign-facts.sh")

const worker = {
  CodeSha256: "expected",
  FunctionName: "launch-campaign-facts-staging",
  FunctionArn: "worker-arn",
  State: "Active",
  LastUpdateStatus: "Successful",
  Handler: "index.handler",
  Timeout: 300,
  Environment: { Variables: { CAMPAIGN_ENV: "staging", FACTS_SSM_REGION: "eu-west-2" } },
}
const dryRun = { status: "dry-run", dry: true, environment: "staging", projectId: "123" }
const enabledSchedule = {
  State: "ENABLED",
  ScheduleExpression: "rate(1 hour)",
  Target: {
    Arn: "worker-arn",
    Input: '{"lcwTask":"lcw.facts-forward","argv":[]}',
    RetryPolicy: { MaximumRetryAttempts: 2 },
    DeadLetterConfig: { Arn: "worker-arn-delivery-failures" },
  },
}
const execution = {
  MaximumRetryAttempts: 2,
  MaximumEventAgeInSeconds: 1800,
  DestinationConfig: { OnFailure: { Destination: "worker-arn-execution-failures" } },
}

/**
 * A fake `aws` for the rollout calls. `lambda invoke` writes FAKE_INVOKE_RESULT to the output
 * file (the argument before `--output json`) and is throttled for the first
 * FAKE_THROTTLED_ATTEMPTS calls; FAKE_INVOKE_STDERR makes it fail outright.
 */
const fakeAws = `printf '%s\\n' "$3 $4" >> "$CALLS"
case "$3 $4" in
  "lambda get-function-configuration") echo "$FAKE_WORKER" ;;
  "lambda invoke")
    attempts=$(( $(cat "$ATTEMPTS" 2>/dev/null || echo 0) + 1 ))
    echo "$attempts" > "$ATTEMPTS"
    if [ "$attempts" -le "\${FAKE_THROTTLED_ATTEMPTS:-0}" ]; then
      echo "An error occurred (TooManyRequestsException) when calling Invoke: Rate Exceeded." >&2
      exit 254
    fi
    if [ -n "\${FAKE_INVOKE_STDERR:-}" ]; then echo "$FAKE_INVOKE_STDERR" >&2; exit 254; fi
    eval "output=\\\${$(( $# - 2 ))}"
    printf '%s' "$FAKE_INVOKE_RESULT" > "$output"
    echo "$FAKE_INVOKE_META" ;;
  "scheduler get-schedule") printf '%s\\n' "$*" >> "$SCHEDULE_CALLS"; echo "$FAKE_SCHEDULE" ;;
  "lambda get-function-event-invoke-config") echo "$FAKE_EXECUTION" ;;
  *) echo "An error occurred (ValidationException): unexpected $*" >&2; exit 1 ;;
esac`

function rollout(variables: Record<string, string> = {}) {
  const box = sandbox({
    FAKE_WORKER: JSON.stringify(worker),
    FAKE_INVOKE_RESULT: JSON.stringify(dryRun),
    FAKE_INVOKE_META: '{"StatusCode":200}',
    FAKE_SCHEDULE: JSON.stringify(enabledSchedule),
    FAKE_EXECUTION: JSON.stringify(execution),
    GITHUB_OUTPUT: "",
    ...variables,
  })
  box.env.ATTEMPTS = join(box.root, "attempts")
  box.env.SCHEDULE_CALLS = join(box.root, "schedule-calls")
  box.fake("aws", fakeAws)
  return box
}

/** A recording sleep: readiness never waits in tests. */
function recordingSleep() {
  const delays: number[] = []
  return { delays, sleep: async (seconds: number) => void delays.push(seconds) }
}

// ── Readiness ────────────────────────────────────────────────────────────────────────────

test("a dry run cannot accept the disabled forwarder response", async () => {
  const disabled = JSON.stringify("No PostHog key — forwarding is off")
  const { env } = rollout({ FAKE_INVOKE_RESULT: disabled })
  await withEnv(env, () => assert.rejects(readiness("staging", "expected"), /invalid readiness/))
})

test("a function error rejects readiness without printing the payload", async () => {
  const { root, env } = rollout({
    FAKE_INVOKE_META: '{"StatusCode":200,"FunctionError":"Unhandled"}',
    FAKE_INVOKE_RESULT: '{"errorMessage":"private-secret"}',
  })
  const result = sh(launcher, ["ready", "staging", "--expected-sha", "expected"], root, env)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /dry-run failed/)
  assert.doesNotMatch(result.stdout + result.stderr, /private-secret/)
})

test("a code change blocks activation", async () => {
  const { env } = rollout()
  await withEnv(env, () =>
    assert.throws(() => workerConfig("staging", "different"), /code changed/),
  )
})

test("readiness checks the worker again after the dry run and exports the digest", async () => {
  const { root, env, calls } = rollout()
  const output = join(root, "github-output")
  const result = sh(launcher, ["ready", "staging", "--expected-sha", "expected"], root, {
    ...env,
    GITHUB_OUTPUT: output,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Facts readiness passed: staging, project 123, SSM region eu-west-2/)
  assert.deepEqual(calls(), [
    "lambda get-function-configuration",
    "lambda invoke",
    "lambda get-function-configuration",
  ])
  assert.equal(readFileSync(output, "utf8"), "code_sha256=expected\n")
})

test("readiness without a digest still returns the deployed one", async () => {
  const { env } = rollout()
  await withEnv(env, async () => assert.equal(await readiness("staging"), "expected"))
})

test("throttling retries until the in-flight worker finishes", async () => {
  const { env, calls } = rollout({ FAKE_THROTTLED_ATTEMPTS: "2" })
  const { delays, sleep } = recordingSleep()
  await withEnv(env, () => readiness("staging", "expected", sleep))
  assert.equal(calls().filter((call) => call === "lambda invoke").length, 3)
  assert.deepEqual(delays, [15, 30])
})

test("persistent throttling stops after a bounded wait", async () => {
  const { env, calls } = rollout({ FAKE_THROTTLED_ATTEMPTS: "99" })
  const { delays, sleep } = recordingSleep()
  await withEnv(env, () =>
    assert.rejects(readiness("staging", "expected", sleep), /remained throttled/),
  )
  assert.equal(calls().filter((call) => call === "lambda invoke").length, 8)
  assert.equal(delays.reduce((sum, delay) => sum + delay, 0), 345)
})

test("access errors are not retried", async () => {
  const { env } = rollout({
    FAKE_INVOKE_STDERR: "An error occurred (AccessDeniedException): private-secret",
  })
  const { delays, sleep } = recordingSleep()
  await withEnv(env, () =>
    assert.rejects(
      readiness("staging", "expected", sleep),
      (error: Error) =>
        /AccessDeniedException/.test(error.message) && !error.message.includes("private-secret"),
    ),
  )
  assert.deepEqual(delays, [])
})

// ── Verification ─────────────────────────────────────────────────────────────────────────

test("delivery acceptance is not execution verification", async () => {
  const wrong = { ...enabledSchedule, Target: { Arn: "wrong-worker" } }
  const { env } = rollout({ FAKE_SCHEDULE: JSON.stringify(wrong) })
  await withEnv(env, () =>
    assert.throws(
      () => verify("staging", { name: "facts", group: "facts" }, "expected"),
      /schedule does not match/,
    ),
  )
})

test("a wrong execution destination fails schedule verification", async () => {
  const wrong = { ...execution, DestinationConfig: { OnFailure: { Destination: "wrong-queue" } } }
  const { env } = rollout({ FAKE_EXECUTION: JSON.stringify(wrong) })
  await withEnv(env, () =>
    assert.throws(
      () => verify("staging", { name: "facts", group: "facts" }, "expected"),
      /execution retries or failure destination/,
    ),
  )
})

test("the scheduled payload is compared as JSON, in any key order", () => {
  assert.equal(isScheduledPayload('{"argv":[],"lcwTask":"lcw.facts-forward"}'), true)
  assert.equal(isScheduledPayload('{"lcwTask":"lcw.facts-forward","argv":["--dry"]}'), false)
  assert.equal(isScheduledPayload('{"lcwTask":"lcw.facts-forward","argv":[],"extra":1}'), false)
  assert.equal(isScheduledPayload("not json"), false)
  assert.equal(isScheduledPayload(undefined), false)
})

test("verify reads the Terraform schedule output and accepts Terraform's key order", () => {
  const reversed = {
    ...enabledSchedule,
    Target: { ...enabledSchedule.Target, Input: '{"argv":[],"lcwTask":"lcw.facts-forward"}' },
  }
  const { root, env, fake } = rollout({ FAKE_SCHEDULE: JSON.stringify(reversed) })
  fake("terraform", `echo '{"name":"facts","group":"launch-campaign-facts-staging"}'`)
  const result = sh(launcher, ["verify", "staging", "--expected-sha", "expected"], root, env)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Verified hourly schedule launch-campaign-facts-staging\/facts/)
})

// ── Pause confirmation ───────────────────────────────────────────────────────────────────

test("the paused command confirms the adopted schedule from Scheduler, not saved output", () => {
  const { root, env } = rollout({ FAKE_SCHEDULE: '{"State":"DISABLED"}' })
  writeFileSync(
    join(root, ADOPTION_TFVARS),
    '{"facts_schedule_name":"legacy-hourly","facts_schedule_group":"default"}',
  )
  const result = sh(launcher, ["paused", "staging"], root, env)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /default\/legacy-hourly is paused/)
  assert.match(
    readFileSync(env.SCHEDULE_CALLS!, "utf8"),
    /--name legacy-hourly --group-name default/,
  )
})

test("without an adoption file the managed schedule is the worker name", () => {
  assert.deepEqual(scheduleIdentity("prod"), {
    name: "launch-campaign-facts-prod",
    group: "launch-campaign-facts-prod",
  })
})

test("an enabled or unreadable schedule is never confirmed paused", async () => {
  const enabled = rollout({ FAKE_SCHEDULE: '{"State":"ENABLED"}' })
  await withEnv(enabled.env, () =>
    assert.throws(() => confirmPaused("staging"), /is ENABLED, not DISABLED/),
  )
  const unreadable = rollout({ FAKE_SCHEDULE: "not json: private-secret" })
  await withEnv(unreadable.env, () =>
    assert.throws(
      () => confirmPaused("staging"),
      (error: Error) =>
        error instanceof CommandFailure &&
        error.code === "invalid-json-output" &&
        !error.message.includes("private-secret"),
    ),
  )
})

// ── CLI contract ─────────────────────────────────────────────────────────────────────────

test("the CLI refuses bad arguments before any AWS or Terraform call", () => {
  const { root, env, calls } = rollout()
  for (const [args, message] of [
    [["ready", "staging", "--expected-sha"], /argument missing/],
    [["ready", "staging", "--expected-sha", ""], /needs a digest/],
    [["ready", "staging", "--expected-shaa", "x"], /Unknown option/],
    [["ready", "staging", "--expected-sha", "x", "extra"], /usage:/],
    [["ready", "dev", "--expected-sha", "x"], /requires staging or prod/],
    [["verify", "staging"], /verify requires --expected-sha/],
    [["adopt", "staging", "--expected-sha", "x"], /adopt takes no --expected-sha/],
    [["paused", "staging", "--expected-sha", "x"], /paused takes no --expected-sha/],
    [["bogus", "staging"], /usage:/],
  ] as Array<[string[], RegExp]>) {
    const result = sh(launcher, args, root, env)
    assert.notEqual(result.status, 0, args.join(" "))
    assert.match(result.stderr, message, args.join(" "))
  }
  assert.deepEqual(calls(), [])
})

// ── tf-apply.sh phases ───────────────────────────────────────────────────────────────────

/** Runs the real tf-apply.sh from a scratch repo with a recording terraform and a fake launcher. */
function applyPhase(
  phase: string,
  {
    readinessFails = false,
    verifyFails = false,
    applyFails = false,
    correctiveApplyFails = false,
    pauseUnconfirmed = false,
    previouslyActive = false,
    monitoringRetained = false,
  } = {},
) {
  const { root, env, fake, calls } = sandbox({
    FACTS_PHASE: phase,
    FACTS_CODE_SHA256: "expected",
    PLAN_ONLY: "false",
    FAKE_APPLY_FAILS: applyFails ? "1" : "",
    FAKE_CORRECTIVE_FAILS: correctiveApplyFails ? "1" : "",
  })
  mkdirSync(join(root, "iac/launch-campaign"), { recursive: true })
  const helpers = join(root, ".github/scripts")
  mkdirSync(helpers, { recursive: true })
  writeFileSync(join(helpers, "tf-apply.sh"), readFileSync(join(scripts, "tf-apply.sh")))
  writeFileSync(
    join(helpers, "campaign-facts.sh"),
    `#!/bin/sh\nprintf '%s\\n' "launcher $*" >> "$CALLS"\n` +
      `[ "$1" = ready ] && exit ${readinessFails ? 1 : 0}\n` +
      `[ "$1" = verify ] && exit ${verifyFails ? 1 : 0}\n` +
      `[ "$1" = paused ] && exit ${pauseUnconfirmed ? 1 : 0}\nexit 0\n`,
    { mode: 0o755 },
  )
  const outputs = {
    facts_schedule: { value: { state: previouslyActive ? "ENABLED" : "DISABLED" } },
    facts_absence_alarm_enabled: { value: monitoringRetained },
  }
  fake(
    "terraform",
    `printf '%s\\n' "$*" >> "$CALLS"
if [ "$1" = show ]; then echo '{"resource_changes":[]}'; fi
if [ "$1" = output ]; then echo '${JSON.stringify(outputs)}'; fi
if [ "$*" = "apply -input=false -lock-timeout=120s tfplan" ] && [ -n "$FAKE_APPLY_FAILS" ]; then exit 1; fi
if [ "$1 $3" = "apply -auto-approve" ] && [ -n "$FAKE_CORRECTIVE_FAILS" ]; then exit 1; fi`,
  )
  const summary = join(root, "summary")
  env.GITHUB_STEP_SUMMARY = summary
  const result = sh(join(helpers, "tf-apply.sh"), ["launch-campaign", "staging"], root, env)
  return {
    result,
    calls: calls().join("\n"),
    summary: existsSync(summary) ? readFileSync(summary, "utf8") : "",
  }
}

test("failed initial or later readiness never applies activation", () => {
  const { result, calls } = applyPhase("activate", { readinessFails: true })
  assert.notEqual(result.status, 0)
  assert.doesNotMatch(calls, /^plan /m)
  assert.doesNotMatch(calls, /^apply /m)
})

test("every provision explicitly pauses even after a previous release", () => {
  const { result, calls } = applyPhase("provision")
  assert.equal(result.status, 0, result.stderr)
  assert.match(calls, /-var facts_schedule_enabled=false/)
  assert.match(calls, /^apply /m)
  assert.match(calls, /-var facts_absence_alarm_enabled=false/)
})

test("a later provision preserves monitoring from an active or paused state", () => {
  for (const [previouslyActive, monitoringRetained] of [
    [true, false],
    [false, true],
  ]) {
    const { result, calls } = applyPhase("provision", { previouslyActive, monitoringRetained })
    assert.equal(result.status, 0, result.stderr)
    assert.match(calls, /-var facts_schedule_enabled=false/)
    assert.match(calls, /-var facts_absence_alarm_enabled=true/)
  }
})

test("successful readiness enables through a saved Terraform plan, then verifies", () => {
  const { result, calls, summary } = applyPhase("activate")
  assert.equal(result.status, 0, result.stderr)
  assert.match(calls, /-var facts_schedule_enabled=true/)
  assert.match(calls, /^apply -input=false -lock-timeout=120s tfplan$/m)
  assert.doesNotMatch(calls, /facts_schedule_enabled=false/)
  assert.match(summary, /applied/)
})

const PAUSE_APPLY =
  /^apply -input=false -auto-approve -lock-timeout=120s -var environment=staging -var facts_schedule_enabled=false -var facts_absence_alarm_enabled=true$/m

test("a failed verification after activation pauses the schedule again with monitoring", () => {
  const { result, calls, summary } = applyPhase("activate", { verifyFails: true })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /activation failed; pausing/)
  assert.match(calls, /^apply -input=false -lock-timeout=120s tfplan$/m)
  assert.match(calls, PAUSE_APPLY)
  assert.ok(calls.indexOf("tfplan") < calls.search(PAUSE_APPLY))
  assert.ok(calls.search(PAUSE_APPLY) < calls.indexOf("launcher paused staging"))
  assert.match(summary, /schedule paused/)
  assert.doesNotMatch(summary, /applied/)
})

test("a partial activation apply pauses the schedule again", () => {
  const { result, calls, summary } = applyPhase("activate", { applyFails: true })
  assert.notEqual(result.status, 0)
  assert.match(calls, PAUSE_APPLY)
  assert.match(calls, /^launcher paused staging$/m)
  assert.match(summary, /schedule paused/)
})

test("a failed corrective apply is never confirmed from saved output", () => {
  // The cached output still says DISABLED from the provision phase; that must not count.
  const { result, calls, summary } = applyPhase("activate", {
    applyFails: true,
    correctiveApplyFails: true,
  })
  assert.notEqual(result.status, 0)
  assert.match(calls, PAUSE_APPLY)
  assert.doesNotMatch(calls, /launcher paused/)
  assert.match(result.stderr, /pause is unconfirmed/)
  assert.match(summary, /NOT confirmed paused/)
  assert.doesNotMatch(summary, /; schedule paused/)
})

test("a schedule Scheduler still reports enabled is reported as unconfirmed", () => {
  const { result, summary } = applyPhase("activate", { verifyFails: true, pauseUnconfirmed: true })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /pause is unconfirmed/)
  assert.match(summary, /NOT confirmed paused/)
})

// ── Workflow order ───────────────────────────────────────────────────────────────────────

const workflow = (name: string) => readFileSync(join(scripts, "../workflows", name), "utf8")

/** One top-level job block of a workflow file. */
function job(text: string, name: string): string {
  const start = text.indexOf(`\n  ${name}:\n`)
  assert.notEqual(start, -1, name)
  const rest = text.slice(start + name.length + 5)
  const next = rest.search(/^ {2}[\w-]+:/m)
  return next === -1 ? rest : rest.slice(0, next)
}

test("one staging trigger uses the whole deployment mutex", () => {
  const entry = workflow("deploy-launch-campaign.yml")
  assert.match(entry, /"iac\/launch-campaign\/\*\*"/)
  assert.match(entry, /"packages\/launch-campaign-web\/\*\*"/)
  assert.match(entry, /"\.github\/scripts\/campaign-facts\*"/)
  assert.match(entry, /uses: \.\/\.github\/workflows\/deploy-new-campaign\.yml/)
  assert.doesNotMatch(workflow("deploy-launch-campaign-infra.yml"), /^ {2}push:/m)
  const shared = workflow("deploy-new-campaign.yml")
  assert.match(shared, /group: deploy-campaign-\$\{\{ inputs\.target \}\}/)
})

test("backend and activation require successful predecessors", () => {
  const text = workflow("deploy-new-campaign.yml")
  const backend = job(text, "backend")
  const activation = job(text, "activate-facts")
  assert.match(backend, /needs: \[guard, infra\]/)
  assert.match(backend, /needs\.infra\.result == 'success'/)
  assert.match(activation, /needs: \[guard, infra, backend\]/)
  assert.match(activation, /needs\.backend\.result == 'success'/)
  assert.match(activation, /!inputs\.dry_run/)
  assert.match(
    activation,
    /facts_code_sha256: \$\{\{ needs\.backend\.outputs\.facts_code_sha256 \}\}/,
  )
})

test("backend waits, migrates, then checks readiness under the code role", () => {
  const text = workflow("campaign-backend.yml")
  const wait = text.indexOf('wait function-updated --function-name "launch-campaign-facts')
  const migrate = text.indexOf("Run database migrations")
  const readinessStep = text.indexOf("Check facts readiness")
  assert.ok(wait !== -1 && wait < migrate && migrate < readinessStep)
  assert.match(text, /\.github\/scripts\/campaign-facts\.sh ready "\$TARGET_ENV" --expected-sha/)
  assert.match(text, /role-to-assume: \$\{\{ inputs\.code_deploy_role_arn \}\}/)
  assert.doesNotMatch(text, /role-to-assume: \$\{\{ vars\.AWS_DEPLOY_ROLE_ARN \}\}/)
})

test("production keeps the release guard", () => {
  const text = workflow("deploy-new-campaign.yml")
  assert.ok(text.includes('"$EVENT_NAME" != push'))
  assert.ok(text.includes("^refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+$"))
  assert.ok(text.includes("options: [staging]"))
})

test("the launcher runs both rollout commands through the dispatcher", () => {
  assert.ok(existsSync(join(scripts, "campaign-facts-rollout.mts")))
  const text = readFileSync(join(scripts, "tf-apply.sh"), "utf8")
  assert.match(text, /campaign-facts\.sh ready "\$ENV" --expected-sha "\$FACTS_CODE_SHA256"/)
  assert.match(text, /campaign-facts\.sh verify "\$ENV" --expected-sha "\$FACTS_CODE_SHA256"/)
  assert.match(text, /campaign-facts\.sh paused "\$ENV"/)
  assert.doesNotMatch(text, /python/)
})
