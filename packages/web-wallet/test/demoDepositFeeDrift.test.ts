/**
 * The demo's fake L1 answers the sweep fee and the per-transaction cap the deployments charge, so a
 * scenario reviewed offline shows the figures a real wallet shows. Read from oxide's pin.
 */
import { readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { DEPOSIT_SWEEP_FEE } from "@oxide/l1-contracts/deploy/deploy_sipa_implementations.js"
import { DEMO_DEPOSIT_FEE, DEMO_TX_AMOUNT_CAP } from "../src/dev/fakeL1Rpc"

/** The bridge seeds of the environment oxide's pin deploys, `brg-v<N>.json`. */
const BRIDGES = resolve(
  process.cwd(),
  "../../vendor/oxide/environments/deployments/seeds/devnext/bridges",
)

describe("the demo's portal terms against oxide's pin", () => {
  it("answers the sweep fee oxide deploys the deposit implementation with", () => {
    expect(DEMO_DEPOSIT_FEE).toBe(DEPOSIT_SWEEP_FEE)
  })

  it("answers the cap the newest bridge deploys with", () => {
    const version = (file: string) => Number(/^brg-v(\d+)\.json$/.exec(file)?.[1] ?? -1)
    const newest = readdirSync(BRIDGES).sort((a, b) => version(b) - version(a))[0]!
    const seed = JSON.parse(readFileSync(resolve(BRIDGES, newest), "utf8")) as {
      deployment: { txAmountCap: string }
    }
    expect(BigInt(seed.deployment.txAmountCap)).toBe(DEMO_TX_AMOUNT_CAP)
  })
})
