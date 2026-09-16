// Command entry for the campaign facts deployment helpers; run it through campaign-facts.sh.
import { adopt } from "./campaign-facts-adopt.mts"

const [command, tier = ""] = process.argv.slice(2)
try {
  if (command === "adopt") adopt(tier, process.env.PLAN_ONLY === "true")
  else throw new Error(`Unknown campaign facts command "${command ?? ""}"; expected adopt`)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
