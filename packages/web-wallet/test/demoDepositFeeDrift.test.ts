/**
 * The demo's fake L1 answers the sweep fee and the per-transaction cap the deployments charge, so a
 * scenario reviewed offline shows the figures a real wallet shows. Read from oxide's pin.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { DEPOSIT_SWEEP_FEE } from "@oxide/l1-contracts/deploy/deploy_sipa_implementations.js"
import { DEMO_DEPOSIT_FEE, DEMO_TX_AMOUNT_CAP } from "../src/dev/fakeL1Rpc"

const DEPLOYMENTS = resolve(process.cwd(), "../../vendor/oxide/deployments")

describe("the demo's portal terms against oxide's pin", () => {
  it("answers the sweep fee oxide deploys the deposit implementation with", () => {
    expect(DEMO_DEPOSIT_FEE).toBe(DEPOSIT_SWEEP_FEE)
  })

  it.each(["dev", "staging", "prod"])("answers the cap %s's active deployment carries", (env) => {
    const record = JSON.parse(readFileSync(resolve(DEPLOYMENTS, `${env}.json`), "utf8")) as {
      activeLabel: string
      labels: Record<string, { caps?: { txAmountCap?: string } }>
    }
    expect(BigInt(record.labels[record.activeLabel]!.caps!.txAmountCap!)).toBe(DEMO_TX_AMOUNT_CAP)
  })
})
