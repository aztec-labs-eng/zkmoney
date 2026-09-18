// Run: .github/scripts/campaign-facts.sh test
// Unit checks for the pure helpers, plus real subprocess runs of the launcher, tf-apply.sh and the
// command wrapper against fake aws/terraform/node executables placed first on PATH.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { ADOPTION_TFVARS, isFactsTarget, selectSchedule } from "./campaign-facts-adopt.mts"
import { CommandFailure, commandFailure, run, runJson } from "./campaign-facts-command.mts"

const scripts = import.meta.dirname
const launcher = join(scripts, "campaign-facts.sh")
const worker = "arn:aws:lambda:us-east-1:123456789012:function:launch-campaign-facts-staging"

/** A fake `aws` answering by service and operation; unknown calls fail like the real CLI. */
const fakeAws = `case "$3 $4" in
  "sts get-caller-identity") echo '{"Account":"123456789012"}' ;;
  "scheduler list-schedules") echo "$FAKE_SCHEDULES" ;;
  "scheduler get-schedule") echo "$FAKE_SCHEDULE" ;;
  "events list-rule-names-by-target") echo "$FAKE_RULES" ;;
  "events list-targets-by-rule") echo "$FAKE_RULE_TARGETS" ;;
  *) echo "An error occurred (ValidationException): unexpected $*" >&2; exit 1 ;;
esac`

/** A fake `terraform` that records every call and answers `show -json` with FAKE_STATE. */
const fakeTerraform = `printf '%s\\n' "$*" >> "$CALLS"
if [ "$1" = show ]; then echo "$FAKE_STATE"; fi`

const scratch: string[] = []
after(() => {
  for (const root of scratch) rmSync(root, { recursive: true, force: true })
})

function sandbox(variables: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "campaign-facts-"))
  scratch.push(root)
  const bin = join(root, "bin")
  mkdirSync(bin)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    AWS_REGION: "us-east-1",
    CALLS: join(root, "calls"),
    FAKE_STATE: "{}",
    FAKE_RULES: '{"RuleNames":[]}',
    ...variables,
  }
  const fake = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  const calls = () =>
    existsSync(env.CALLS!) ? readFileSync(env.CALLS!, "utf8").trim().split("\n") : []
  return { root, env, fake, calls }
}

const sh = (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) =>
  spawnSync("bash", [command, ...args], { cwd, env, encoding: "utf8" })

test("selectSchedule reuses the one existing schedule identity", () => {
  const existing = { Name: "operator-created", GroupName: "default" }
  assert.equal(selectSchedule([existing]), existing)
  assert.equal(selectSchedule([]), undefined)
})

test("selectSchedule refuses duplicate schedules", () => {
  assert.throws(() => selectSchedule([{}, {}]), /Multiple/)
})

test("isFactsTarget distinguishes API facts tasks from the dedicated worker", () => {
  assert.equal(isFactsTarget({ Arn: "worker" }, "api", "worker"), true)
  const facts = '{"lcwTask":"lcw.facts-forward","argv":[]}'
  assert.equal(isFactsTarget({ Arn: "api", Input: facts }, "api", "worker"), true)
  const migrate = '{"lcwTask":"lcw.db-migrate"}'
  assert.equal(isFactsTarget({ Arn: "api", Input: migrate }, "api", "worker"), false)
  assert.equal(isFactsTarget({ Arn: "api", Input: "not json" }, "api", "worker"), false)
  assert.equal(isFactsTarget({ Arn: "api", Input: "[1]" }, "api", "worker"), false)
  assert.equal(isFactsTarget({ Arn: "other" }, "api", "worker"), false)
})

test("known failures map to bounded diagnostic codes without the raw output", () => {
  const cases: Array<[string, string]> = [
    ["An error occurred (AccessDeniedException): private-secret", "AccessDeniedException"],
    ["An error occurred (TooManyRequestsException): private-secret", "TooManyRequestsException"],
    ["Error acquiring the state lock: private-secret", "terraform-state-locked"],
    [
      "The SSO session associated with this profile has expired: private-secret",
      "aws-sso-session-invalid",
    ],
    ["An error occurred (private-secret): private-secret", "unclassified-command-error"],
  ]
  for (const [stderr, expected] of cases) {
    const error = commandFailure("Test operation", stderr)
    assert.equal(error.code, expected)
    assert.match(String(error), new RegExp(expected))
    assert.doesNotMatch(String(error), /private-secret/)
  }
})

test("run maps a real failure, a missing binary and non-JSON output to bounded codes", () => {
  const { env, fake } = sandbox()
  fake("terraform", 'echo "Error acquiring the state lock: private-secret" >&2; exit 1')
  fake("aws", 'echo "Not JSON: private-secret"')
  const previous = process.env.PATH
  process.env.PATH = env.PATH!
  try {
    assert.throws(
      () => run("Terraform import", "terraform", ["import", "resource", "id"]),
      (error: unknown) =>
        error instanceof CommandFailure &&
        error.code === "terraform-state-locked" &&
        !error.message.includes("private-secret"),
    )
    assert.throws(
      () => run("Missing tool", "campaign-facts-no-such-binary", []),
      (error: unknown) => error instanceof CommandFailure && error.code === "ENOENT",
    )
    assert.throws(
      () => runJson("AWS sts get-caller-identity", "aws", ["sts", "get-caller-identity"]),
      (error: unknown) =>
        error instanceof CommandFailure &&
        error.code === "invalid-json-output" &&
        !error.message.includes("private-secret"),
    )
  } finally {
    process.env.PATH = previous
  }
})

test("runJson accepts a multi-MiB response", () => {
  const { env, fake } = sandbox()
  const name = '"$(head -c 3145728 /dev/zero | tr "\\0" x)"'
  fake("aws", `printf '{"Schedules":[{"Name":"%s"}]}' ${name}`)
  const previous = process.env.PATH
  process.env.PATH = env.PATH!
  try {
    const listing = runJson<{ Schedules: Array<{ Name: string }> }>("AWS scheduler list", "aws", [])
    assert.equal(listing.Schedules[0].Name.length, 3 * 1024 * 1024)
  } finally {
    process.env.PATH = previous
  }
})

test("the launcher refuses a Node without built-in TypeScript", () => {
  const { root, env, fake } = sandbox()
  fake("node", 'echo v20.10.0')
  const result = sh(launcher, ["adopt", "staging"], root, env)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Node >= 22\.13\.0/)
  assert.match(result.stderr, /v20\.10\.0/)
})

test("the launcher reports refusals on stderr and exits non-zero", () => {
  const { root, env, fake } = sandbox()
  fake("aws", fakeAws)
  for (const [args, message] of [
    [["adopt", "dev"], /requires staging or prod/],
    [["bogus"], /Unknown campaign facts command/],
  ] as Array<[string[], RegExp]>) {
    const result = sh(launcher, args, root, env)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, message)
  }
})

test("switching environment clears the generated schedule name", () => {
  const { root, env, fake } = sandbox({ FAKE_SCHEDULES: '{"Schedules":[]}' })
  fake("aws", fakeAws)
  writeFileSync(join(root, ADOPTION_TFVARS), '{"facts_schedule_name":"staging-name"}')
  const result = sh(launcher, ["adopt", "prod"], root, env)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /No existing facts schedule found/)
  assert.equal(existsSync(join(root, ADOPTION_TFVARS)), false)
})

const existing = {
  Name: "existing-facts",
  GroupName: "default",
  State: "ENABLED",
  Target: { Arn: worker },
}

const stateOwning = (address: string, id: string) => ({
  values: { root_module: { resources: [{ address, values: { id } }] } },
})

const importCall = (id: string) =>
  "import -input=false -lock-timeout=120s -var environment=staging " +
  `aws_scheduler_schedule.facts[0] ${id}`

test("an existing default-group schedule is imported with its group and live state", () => {
  const schedule = existing
  const { root, env, fake, calls } = sandbox({
    FAKE_SCHEDULES: JSON.stringify({ Schedules: [schedule] }),
    FAKE_SCHEDULE: JSON.stringify(schedule),
  })
  fake("aws", fakeAws)
  fake("terraform", fakeTerraform)
  const result = sh(launcher, ["adopt", "staging"], root, env)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Existing facts schedule: default\/existing-facts, state=ENABLED/)
  assert.deepEqual(JSON.parse(readFileSync(join(root, ADOPTION_TFVARS), "utf8")), {
    facts_schedule_name: "existing-facts",
    facts_schedule_group: "default",
    facts_schedule_enabled: true,
  })
  assert.deepEqual(calls(), ["show -json", importCall("default/existing-facts")])
})

test("a schedule in the Terraform-named group imports the group first, once", () => {
  const group = "launch-campaign-facts-staging"
  const schedule = { Name: group, GroupName: group, State: "DISABLED", Target: { Arn: worker } }
  const { root, env, fake, calls } = sandbox({
    FAKE_SCHEDULES: JSON.stringify({ Schedules: [schedule] }),
    FAKE_SCHEDULE: JSON.stringify(schedule),
    FAKE_STATE: JSON.stringify(stateOwning("aws_scheduler_schedule_group.facts[0]", group)),
  })
  fake("aws", fakeAws)
  fake("terraform", fakeTerraform)
  const result = sh(launcher, ["adopt", "staging"], root, env)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(calls(), ["show -json", importCall(`${group}/${group}`)])
  assert.deepEqual(JSON.parse(readFileSync(join(root, ADOPTION_TFVARS), "utf8")), {
    facts_schedule_name: group,
    facts_schedule_group: group,
    facts_schedule_enabled: false,
  })
})

test("state owning a different schedule, or plan-only without adoption, refuses", () => {
  const variables = {
    FAKE_SCHEDULES: JSON.stringify({ Schedules: [existing] }),
    FAKE_SCHEDULE: JSON.stringify(existing),
  }
  const owned = stateOwning("aws_scheduler_schedule.facts[0]", "default/other")
  for (const [extra, message] of [
    [{ FAKE_STATE: JSON.stringify(owned) }, /owns a different facts schedule/],
    [{ PLAN_ONLY: "true" }, /needs state adoption/],
  ] as Array<[Record<string, string>, RegExp]>) {
    const { root, env, fake, calls } = sandbox({ ...variables, ...extra })
    fake("aws", fakeAws)
    fake("terraform", fakeTerraform)
    const result = sh(launcher, ["adopt", "staging"], root, env)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, message)
    assert.deepEqual(calls(), ["show -json"])
  }
})

test("a legacy EventBridge facts rule blocks adoption", () => {
  const { root, env, fake, calls } = sandbox({
    FAKE_SCHEDULES: '{"Schedules":[]}',
    FAKE_RULES: '{"RuleNames":["old-facts-rule"]}',
    FAKE_RULE_TARGETS: JSON.stringify({ Targets: [{ Arn: worker }] }),
  })
  fake("aws", fakeAws)
  fake("terraform", fakeTerraform)
  const result = sh(launcher, ["adopt", "staging"], root, env)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Legacy EventBridge facts rule old-facts-rule exists/)
  assert.deepEqual(calls(), [])
})

test("a failed CLI call surfaces its bounded code, never the raw stderr", () => {
  const { root, env, fake } = sandbox()
  fake("aws", 'echo "An error occurred (AccessDeniedException): private-secret" >&2; exit 1')
  const result = sh(launcher, ["adopt", "staging"], root, env)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /AWS sts get-caller-identity failed \(AccessDeniedException\)/)
  assert.doesNotMatch(result.stderr, /private-secret/)
})

test("a failed init still removes the adopted schedule name", () => {
  const { root, env, fake } = sandbox()
  const target = join(root, "iac/launch-campaign")
  mkdirSync(target, { recursive: true })
  const generated = join(target, ADOPTION_TFVARS)
  writeFileSync(generated, '{"facts_schedule_name":"staging-only"}')
  fake("terraform", "exit 1")
  const result = sh(join(scripts, "tf-apply.sh"), ["launch-campaign", "staging"], root, env)
  assert.notEqual(result.status, 0)
  assert.equal(existsSync(generated), false)
})
