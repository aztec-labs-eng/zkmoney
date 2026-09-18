// Adopts one existing campaign facts schedule into Terraform state before a plan or apply, so a
// schedule created outside Terraform is managed instead of duplicated. It keeps the schedule's
// name, group and state.
import { rmSync, writeFileSync } from "node:fs"
import { aws, awsRegion, run, runJson } from "./campaign-facts-command.mts"

/** Generated beside the root for one apply; tf-apply.sh removes it on every exit. */
export const ADOPTION_TFVARS = "facts-adopt.auto.tfvars.json"

const SCHEDULE_ADDRESS = "aws_scheduler_schedule.facts[0]"
const GROUP_ADDRESS = "aws_scheduler_schedule_group.facts[0]"

interface ScheduleTarget {
  Arn?: string
  Input?: string
}

interface Schedule {
  Name: string
  GroupName: string
  State?: string
  Target: ScheduleTarget
}

interface TerraformState {
  values?: { root_module?: { resources?: Array<{ address: string; values: { id?: string } }> } }
}

/** The dedicated worker, or the API function invoked with the facts task. */
export function isFactsTarget(target: ScheduleTarget, apiArn: string, workerArn: string): boolean {
  if (target.Arn === workerArn) return true
  if (target.Arn !== apiArn) return false
  try {
    const input: unknown = JSON.parse(target.Input ?? "{}")
    return (
      typeof input === "object" &&
      input !== null &&
      (input as { lcwTask?: unknown }).lcwTask === "lcw.facts-forward"
    )
  } catch {
    return false
  }
}

export function selectSchedule<T>(schedules: T[]): T | undefined {
  if (schedules.length > 1) {
    throw new Error("Multiple campaign facts schedules exist; reconcile them before deployment")
  }
  return schedules[0]
}

export function adopt(tier: string, planOnly: boolean): void {
  if (tier !== "staging" && tier !== "prod") {
    throw new Error("Schedule adoption requires staging or prod")
  }
  rmSync(ADOPTION_TFVARS, { force: true })
  const account = aws<{ Account: string }>(["sts", "get-caller-identity"]).Account
  const functions = `arn:aws:lambda:${awsRegion()}:${account}:function:launch-campaign-`
  const apiArn = `${functions}api-${tier}`
  const workerArn = `${functions}facts-${tier}`

  const matches: Schedule[] = []
  const rows = aws<{ Schedules?: Schedule[] }>(["scheduler", "list-schedules"]).Schedules ?? []
  for (const row of rows) {
    if (row.Target.Arn !== apiArn && row.Target.Arn !== workerArn) continue
    const schedule = aws<Schedule>([
      "scheduler",
      "get-schedule",
      "--name",
      row.Name,
      "--group-name",
      row.GroupName,
    ])
    if (isFactsTarget(schedule.Target, apiArn, workerArn)) matches.push(schedule)
  }

  // A legacy EventBridge rule must be migrated explicitly, never run beside a new schedule.
  for (const arn of [apiArn, workerArn]) {
    const rules =
      aws<{ RuleNames?: string[] }>(["events", "list-rule-names-by-target", "--target-arn", arn])
        .RuleNames ?? []
    for (const rule of rules) {
      const targets =
        aws<{ Targets?: ScheduleTarget[] }>(["events", "list-targets-by-rule", "--rule", rule])
          .Targets ?? []
      if (targets.some((target) => isFactsTarget(target, apiArn, workerArn))) {
        throw new Error(
          `Legacy EventBridge facts rule ${rule} exists; ` +
            "migrate it before creating a Scheduler schedule",
        )
      }
    }
  }

  const selected = selectSchedule(matches)
  if (!selected) {
    console.log("No existing facts schedule found")
    return
  }
  const { Name: name, GroupName: group } = selected
  const scheduleId = `${group}/${name}`
  writeFileSync(
    ADOPTION_TFVARS,
    JSON.stringify({
      facts_schedule_name: name,
      facts_schedule_group: group,
      facts_schedule_enabled: selected.State === "ENABLED",
    }),
  )

  const state = runJson<TerraformState>("Terraform show", "terraform", ["show", "-json"])
  const resources = new Map(
    (state.values?.root_module?.resources ?? []).map((resource) => [
      resource.address,
      resource.values,
    ]),
  )
  const owned = resources.get(SCHEDULE_ADDRESS)
  if (owned && owned.id !== scheduleId) {
    throw new Error("Terraform owns a different facts schedule; reconcile state before deployment")
  }
  console.log(
    `Existing facts schedule: ${scheduleId}, state=${selected.State}; adopting before apply`,
  )
  if (planOnly) {
    if (!owned) {
      throw new Error(
        "Existing schedule needs state adoption; " +
          "use the normal deployment before planning activation",
      )
    }
    return
  }

  // A schedule in another group keeps that group; only the Terraform-named group is imported.
  const imports: Array<[address: string, id: string]> = []
  if (group === `launch-campaign-facts-${tier}`) imports.push([GROUP_ADDRESS, group])
  imports.push([SCHEDULE_ADDRESS, scheduleId])
  for (const [address, id] of imports) {
    if (resources.has(address)) continue
    run("Terraform import", "terraform", [
      "import",
      "-input=false",
      "-lock-timeout=120s",
      "-var",
      `environment=${tier}`,
      address,
      id,
    ])
    console.log(`Adopted ${address}`)
  }
}
