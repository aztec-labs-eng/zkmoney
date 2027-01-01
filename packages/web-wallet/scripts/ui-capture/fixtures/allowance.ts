import * as actual from "../../../../front-core/src/engine/sponsorship/readAllowance"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import { DEMO_L2_ADDRESS } from "../../../src/dev/demoFixtures"
import { fixtureState } from "./control"
import { field } from "./data"

const STATES = ["available", "not-subscribed", "empty", "spent", "unavailable", "retry"] as const
type AllowanceState = (typeof STATES)[number]
const DAY = 86_400
const AZTEC = 10n ** 18n
const RETRY_CONTROLS = '[data-testid="about-limits-sponsorship-retry"]'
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

/** `?allowanceFixture=<state>`; without it the read stays pending. */
function allowanceState(): AllowanceState | null {
  const value = new URLSearchParams(location.search).get("allowanceFixture")
  if (value === null) return null
  if (!STATES.includes(value as AllowanceState))
    throw new Error(`Unknown allowance fixture: ${value}`)
  return value as AllowanceState
}

/** The rail's reads: `has_allowance`, `get_allowance` and `get_config`. */
function allowanceFor(state: Exclude<AllowanceState, "unavailable" | "retry">): ClaimFpcAllowance {
  const read = (
    subscribed: boolean,
    spendable: bigint,
    refillPeriod: number,
  ): ClaimFpcAllowance => ({
    subscribed,
    spendable,
    allowance: 500n * AZTEC,
    refillPeriod,
  })
  switch (state) {
    case "available":
      return read(true, (48_765n * AZTEC) / 100n, DAY)
    case "not-subscribed":
      return read(false, 0n, DAY)
    case "empty":
      return read(true, 0n, DAY)
    case "spent":
      return read(true, 0n, 0)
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
    payer: deps.account.getAddress().toString(),
    allowance: allowanceFor(state === "retry" ? "available" : state),
  }
}

/** The capture has no PXE to wait for: the fixture read takes the demo account. */
export const sponsorDeps: typeof actual.sponsorDeps = async (session, signal) => {
  if (!fixtureState()) return actual.sponsorDeps(session, signal)
  const address = { toString: () => DEMO_L2_ADDRESS }
  return { session, account: { getAddress: () => address } } as never
}
