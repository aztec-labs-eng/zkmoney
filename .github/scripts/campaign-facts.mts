// Command entry for the campaign facts deployment helpers; run it through campaign-facts.sh.
import { parseArgs } from "node:util"
import { adopt } from "./campaign-facts-adopt.mts"
import { runJson } from "./campaign-facts-command.mts"
import {
  confirmPaused,
  readiness,
  verify,
  type ScheduleIdentity,
} from "./campaign-facts-rollout.mts"

const USAGE =
  "usage: campaign-facts.sh <adopt|ready|verify|paused> <staging|prod> [--expected-sha <digest>]"

/** Strict parsing: an unknown option, a missing value or a stray argument stops before any I/O. */
function parseCommand(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { "expected-sha": { type: "string" } },
    strict: true,
    allowPositionals: true,
  })
  const [command, tier] = positionals
  if (positionals.length !== 2 || !["adopt", "ready", "verify", "paused"].includes(command)) {
    throw new Error(USAGE)
  }
  if (tier !== "staging" && tier !== "prod") throw new Error(`${command} requires staging or prod`)
  const expectedSha = values["expected-sha"]
  if (expectedSha === "") throw new Error("--expected-sha needs a digest")
  if (command === "verify" && !expectedSha) throw new Error("verify requires --expected-sha")
  if (command !== "ready" && command !== "verify" && expectedSha) {
    throw new Error(`${command} takes no --expected-sha`)
  }
  return { command, tier, expectedSha }
}

try {
  const { command, tier, expectedSha } = parseCommand(process.argv.slice(2))
  if (command === "adopt") adopt(tier, process.env.PLAN_ONLY === "true")
  else if (command === "ready") await readiness(tier, expectedSha)
  else if (command === "paused") confirmPaused(tier)
  else {
    const schedule = runJson<ScheduleIdentity>("Terraform output", "terraform", [
      "output",
      "-json",
      "facts_schedule",
    ])
    verify(tier, schedule, expectedSha!)
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
