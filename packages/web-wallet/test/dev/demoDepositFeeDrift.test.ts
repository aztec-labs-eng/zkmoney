/**
 * The demo's fake L1 answers the deposit fee the deployer defaults to and the per-transaction cap of
 * oxide's pin, so a scenario reviewed offline shows the figures a real wallet shows.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { DEPOSIT_SWEEP_FEE } from "@obsidion/l1-contracts/deploy/deploy_forwarding_table.js"
import { DEMO_DEPOSIT_FEE, DEMO_TX_AMOUNT_CAP } from "../../src/dev/fakeL1Rpc"

/** The DAI bridge seed of the environment oxide's pin deploys. */
const DAI_BRIDGE = resolve(
  process.cwd(),
  "../../vendor/oxide/environments/deployments/seeds/devnext/bridges/brg-dai.json",
)

function daiBridge(): { txAmountCap: string } {
  return JSON.parse(readFileSync(DAI_BRIDGE, "utf8")).deployment
}

describe("the demo's portal terms against the deployed ones", () => {
  it("answers the fee the forwarding table charges a deposit", () => {
    expect(DEMO_DEPOSIT_FEE).toBe(DEPOSIT_SWEEP_FEE)
  })

  it("answers the cap the DAI bridge deploys with", () => {
    expect(BigInt(daiBridge().txAmountCap)).toBe(DEMO_TX_AMOUNT_CAP)
  })
})
