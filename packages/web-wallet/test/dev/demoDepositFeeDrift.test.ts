/**
 * The demo's fake L1 answers the sweep fee, the per-transaction cap and the withdrawal fee the
 * deployments charge, so a scenario reviewed offline shows the figures a real wallet shows. Read
 * from oxide's pin.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { DEPOSIT_SWEEP_FEE } from "@oxide/l1-contracts/deploy/deploy_forwarding_table.js"
import { DEMO_DEPOSIT_FEE, DEMO_TX_AMOUNT_CAP, DEMO_WITHDRAWAL_FEE } from "../../src/app/practice/fakeL1Rpc"

/** The DAI bridge seed of the environment oxide's pin deploys. */
const DAI_BRIDGE = resolve(
  process.cwd(),
  "../../vendor/oxide/environments/deployments/seeds/devnext/bridges/brg-dai.json",
)

function daiBridge(): { txAmountCap: string; withdrawalFee: string } {
  return JSON.parse(readFileSync(DAI_BRIDGE, "utf8")).deployment
}

describe("the demo's portal terms against oxide's pin", () => {
  it("answers the sweep tip oxide's forwarding table charges a deposit", () => {
    expect(DEMO_DEPOSIT_FEE).toBe(DEPOSIT_SWEEP_FEE)
  })

  it("answers the cap the DAI bridge deploys with", () => {
    expect(BigInt(daiBridge().txAmountCap)).toBe(DEMO_TX_AMOUNT_CAP)
  })

  it("answers the withdrawal fee the DAI bridge's executor charges", () => {
    expect(BigInt(daiBridge().withdrawalFee)).toBe(DEMO_WITHDRAWAL_FEE)
  })
})
