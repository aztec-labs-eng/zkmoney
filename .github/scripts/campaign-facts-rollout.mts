// Readiness and verification for the Terraform-managed campaign facts worker.
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ADOPTION_TFVARS } from "./campaign-facts-adopt.mts"
import { CommandFailure, aws } from "./campaign-facts-command.mts"

interface WorkerConfiguration {
  CodeSha256: string
  FunctionName: string
  FunctionArn: string
  Handler?: string
  Timeout?: number
  State?: string
  LastUpdateStatus?: string
  Environment?: { Variables?: Record<string, string> }
}

interface InvokeResult {
  StatusCode?: number
  FunctionError?: string
}

interface ScheduleDetails {
  State?: string
  ScheduleExpression?: string
  Target?: {
    Arn?: string
    Input?: string
    DeadLetterConfig?: { Arn?: string }
    RetryPolicy?: { MaximumRetryAttempts?: number }
  }
}

interface EventInvokeConfig {
  MaximumRetryAttempts?: number
  MaximumEventAgeInSeconds?: number
  DestinationConfig?: { OnFailure?: { Destination?: string } }
}

export interface ScheduleIdentity {
  name: string
  group: string
}

/** Backoff while an in-flight run holds the worker's single reserved slot: 345 seconds in all. */
const THROTTLE_DELAYS_SECONDS = [15, 30, 60, 60, 60, 60, 60]

export type Sleep = (seconds: number) => Promise<void>

const wait: Sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))

const workerName = (tier: string) => `launch-campaign-facts-${tier}`

/** The deployed worker, checked against the runtime contract and, when given, a code digest. */
export function workerConfig(tier: string, expectedSha?: string): WorkerConfiguration {
  const config = aws<WorkerConfiguration>([
    "lambda",
    "get-function-configuration",
    "--function-name",
    workerName(tier),
  ])
  const values = config.Environment?.Variables ?? {}
  if (
    values.CAMPAIGN_ENV !== tier ||
    !values.FACTS_SSM_REGION ||
    config.Handler !== "index.handler" ||
    config.Timeout !== 300 ||
    config.LastUpdateStatus !== "Successful" ||
    config.State !== "Active"
  ) {
    throw new Error("Facts worker runtime configuration or update state is not ready")
  }
  if (expectedSha && config.CodeSha256 !== expectedSha) {
    throw new Error("Facts worker code changed after deployment/readiness; refusing activation")
  }
  return config
}

// Disabling Scheduler does not cancel an in-flight execution or Lambda async retry. Retry only
// rejected (not executed) requests; never retry a function error or read timeout.
async function invokeDryRun(tier: string, output: string, sleep: Sleep): Promise<InvokeResult> {
  for (let attempt = 0; ; attempt++) {
    try {
      return aws<InvokeResult>([
        "lambda",
        "invoke",
        "--function-name",
        workerName(tier),
        "--invocation-type",
        "RequestResponse",
        "--cli-read-timeout",
        "360",
        "--cli-binary-format",
        "raw-in-base64-out",
        "--payload",
        JSON.stringify({ lcwTask: "lcw.facts-forward", argv: ["--dry"] }),
        output,
      ])
    } catch (error) {
      const throttled = error instanceof CommandFailure && error.code === "TooManyRequestsException"
      if (!throttled) throw error
      const delay = THROTTLE_DELAYS_SECONDS[attempt]
      if (delay === undefined) {
        throw new Error(
          "Facts readiness remained throttled (TooManyRequestsException); " +
            "wait for in-flight work and retry deployment",
        )
      }
      console.log(`Facts readiness throttled by an in-flight invocation; retrying in ${delay}s`)
      await sleep(delay)
    }
  }
}

function dryRunResult(output: string): Record<string, unknown> | undefined {
  try {
    const result: unknown = JSON.parse(readFileSync(output, "utf8"))
    if (typeof result === "object" && result !== null && !Array.isArray(result)) {
      return result as Record<string, unknown>
    }
  } catch {
    // The worker's payload is not part of any log; the caller reports one bounded refusal.
  }
  return undefined
}

/** Dry-runs the deployed worker and returns its code digest, also written to GITHUB_OUTPUT. */
export async function readiness(
  tier: string,
  expectedSha?: string,
  sleep: Sleep = wait,
): Promise<string> {
  const config = workerConfig(tier, expectedSha)
  const directory = mkdtempSync(join(tmpdir(), "facts-readiness-"))
  let result: Record<string, unknown> | undefined
  try {
    const output = join(directory, "result.json")
    const meta = await invokeDryRun(tier, output, sleep)
    if (meta.FunctionError || meta.StatusCode !== 200) {
      throw new Error(
        "Facts dry-run failed; inspect the dedicated worker logs (no schedule activation)",
      )
    }
    result = dryRunResult(output)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  const environment = tier === "prod" ? "production" : "staging"
  if (
    !result ||
    result.status !== "dry-run" ||
    result.dry !== true ||
    result.environment !== environment ||
    !result.projectId
  ) {
    throw new Error("Facts dry-run returned an invalid readiness result")
  }
  workerConfig(tier, config.CodeSha256)
  const region = config.Environment?.Variables?.FACTS_SSM_REGION
  console.log(
    `Facts readiness passed: ${environment}, project ${result.projectId}, SSM region ${region}`,
  )
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `code_sha256=${config.CodeSha256}\n`)
  }
  return config.CodeSha256
}

/** The scheduled payload, compared as JSON so Terraform's key order does not matter. */
export function isScheduledPayload(input: string | undefined): boolean {
  try {
    const payload: unknown = JSON.parse(input ?? "{}")
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return false
    const { lcwTask, argv } = payload as { lcwTask?: unknown; argv?: unknown }
    return (
      Object.keys(payload).length === 2 &&
      lcwTask === "lcw.facts-forward" &&
      Array.isArray(argv) &&
      argv.length === 0
    )
  } catch {
    return false
  }
}

/** The managed schedule: the identity this apply adopted if it found one, else the worker name. */
export function scheduleIdentity(tier: string): ScheduleIdentity {
  const worker = workerName(tier)
  try {
    const adopted = JSON.parse(readFileSync(ADOPTION_TFVARS, "utf8")) as {
      facts_schedule_name?: unknown
      facts_schedule_group?: unknown
    } | null
    const name = adopted?.facts_schedule_name
    const group = adopted?.facts_schedule_group
    if (typeof name === "string" && name) {
      return { name, group: typeof group === "string" && group ? group : worker }
    }
  } catch {
    // No adoption file: Terraform names the schedule and its group after the worker.
  }
  return { name: worker, group: worker }
}

/** Confirms from Scheduler, never from saved Terraform output, that the schedule is paused. */
export function confirmPaused(tier: string): void {
  const schedule = scheduleIdentity(tier)
  const actual = aws<ScheduleDetails>([
    "scheduler",
    "get-schedule",
    "--name",
    schedule.name,
    "--group-name",
    schedule.group,
  ])
  const id = `${schedule.group}/${schedule.name}`
  if (actual.State !== "DISABLED") {
    const state = actual.State ?? "in an unknown state"
    throw new Error(`Facts schedule ${id} is ${state}, not DISABLED`)
  }
  console.log(`Facts schedule ${id} is paused`)
}

/** Checks the enabled schedule and the worker's asynchronous retry contract after activation. */
export function verify(tier: string, schedule: ScheduleIdentity, expectedSha: string): void {
  const config = workerConfig(tier, expectedSha)
  const actual = aws<ScheduleDetails>([
    "scheduler",
    "get-schedule",
    "--name",
    schedule.name,
    "--group-name",
    schedule.group,
  ])
  const target = actual.Target ?? {}
  const queues = config.FunctionArn.replace(":lambda:", ":sqs:").replace(":function:", ":")
  if (
    actual.State !== "ENABLED" ||
    actual.ScheduleExpression !== "rate(1 hour)" ||
    target.Arn !== config.FunctionArn ||
    !isScheduledPayload(target.Input) ||
    target.DeadLetterConfig?.Arn !== `${queues}-delivery-failures` ||
    target.RetryPolicy?.MaximumRetryAttempts !== 2
  ) {
    throw new Error("Facts schedule does not match the enabled Terraform contract")
  }
  const execution = aws<EventInvokeConfig>([
    "lambda",
    "get-function-event-invoke-config",
    "--function-name",
    config.FunctionName,
  ])
  if (
    execution.MaximumRetryAttempts !== 2 ||
    execution.MaximumEventAgeInSeconds !== 1800 ||
    execution.DestinationConfig?.OnFailure?.Destination !== `${queues}-execution-failures`
  ) {
    throw new Error(
      "Facts asynchronous execution retries or failure destination do not match Terraform",
    )
  }
  console.log(
    `Verified hourly schedule ${schedule.group}/${schedule.name} targeting ${config.FunctionName}`,
  )
}
