/**
 * The demo's fake L1 answers the same portal cut the deployments charge, so a scenario reviewed
 * offline shows the figures a real wallet shows. Read from oxide's committed deployment records.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { DEMO_FPC_FUNDING_CUT } from "../src/dev/fakeL1Rpc"

const DEPLOYMENTS = resolve(process.cwd(), "../../vendor/oxide/deployments")

describe("the demo's portal cut against oxide's pin", () => {
  it.each(["dev", "staging", "prod"])("answers the cut %s's active deployment carries", (env) => {
    const record = JSON.parse(readFileSync(resolve(DEPLOYMENTS, `${env}.json`), "utf8")) as {
      activeLabel: string
      labels: Record<string, { fpcFundingCut?: string }>
    }
    expect(BigInt(record.labels[record.activeLabel]!.fpcFundingCut!)).toBe(DEMO_FPC_FUNDING_CUT)
  })
})
