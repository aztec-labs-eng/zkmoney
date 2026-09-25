import * as actual from "../../../src/features/allowance/readAllowance"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import { fixtureState } from "./control"
import { field } from "./data"

const STATES = [
  "available",
  "not-subscribed",
  "refill-due",
  "exhausted",
  "legacy-exhausted",
  "spent",
  "unavailable",
  "retry",
] as const
type AllowanceState = (typeof STATES)[number]
const DAY = 86_400
const RETRY_CONTROLS =
  '[data-testid="about-limits-sponsorship-retry"], [data-testid="sponsored-allowance-retry"]'
// `retry` fails until the user activates a retry control: dev StrictMode remounts start extra reads,
// so a read count cannot tell a retry from a remount.
let retried = false
document.addEventListener(
  "click",
  (event) => {
    if ((event.target as Element | null)?.closest?.(RETRY_CONTROLS)) retried = true
  },
  true,
)

/** `?allowanceFixture=<state>`; without it the read stays pending, as it did before this fixture. */
function allowanceState(): AllowanceState | null {
  const value = new URLSearchParams(location.search).get("allowanceFixture")
  if (value === null) return null
  if (!STATES.includes(value as AllowanceState))
    throw new Error(`Unknown allowance fixture: ${value}`)
  return value as AllowanceState
}

function summary(fields: Partial<ClaimFpcAllowance> & { renewsAt?: number }): ClaimFpcAllowance {
  const now = Math.floor(Date.now() / 1000)
  return {
    source: "summary",
    subscribed: true,
    uses: 0,
    nextUses: 0,
    maxTx: 100,
    refillPeriod: DAY,
    spendable: false,
    available: 0,
    renewsAt: now + DAY,
    anchor: { blockNumber: 1, timestamp: now },
    ...fields,
  } as ClaimFpcAllowance
}

function allowanceFor(state: Exclude<AllowanceState, "unavailable" | "retry">): ClaimFpcAllowance {
  const now = Math.floor(Date.now() / 1000)
  switch (state) {
    case "available":
      return summary({ uses: 42, nextUses: 42, available: 42, spendable: true })
    case "not-subscribed":
      return summary({ subscribed: false })
    case "refill-due":
      return summary({ spendable: true, available: 99 })
    case "exhausted":
      return summary({ renewsAt: now + 12_000 })
    case "legacy-exhausted":
      return { source: "legacy", subscribed: true, uses: 0, maxTx: 100, refillPeriod: DAY }
    case "spent":
      return summary({ refillPeriod: 0, renewsAt: undefined })
  }
}

export const readSponsoredAllowance: typeof actual.readSponsoredAllowance = async (deps) => {
  if (!fixtureState()) return actual.readSponsoredAllowance(deps)
  const state = allowanceState()
  if (!state) return new Promise(() => {})
  if (state === "unavailable" || (state === "retry" && !retried)) {
    throw new Error("Capture allowance read is unavailable")
  }
  return {
    fpcAddress: field("fc"),
    railId: 1,
    allowance: allowanceFor(state === "retry" ? "available" : state),
  }
}
