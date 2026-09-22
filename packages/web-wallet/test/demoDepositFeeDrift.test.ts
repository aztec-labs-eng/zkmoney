/**
 * The demo's fake L1 answers the same portal cut the deployments charge, so a scenario reviewed
 * offline shows the figures a real wallet shows. Read as text rather than imported: the vendored
 * module pulls the whole deploy library, and its AWS and Aztec imports are not this package's.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { DEMO_FPC_FUNDING_CUT } from "../src/dev/fakeL1Rpc"

const PROFILES = resolve(
  process.cwd(),
  "../../vendor/oxide/yarn-project/deploy-lib/src/deployment_env_profile.ts",
)

describe("the demo's portal cut against oxide's pin", () => {
  it("answers the cut every deployment profile carries", () => {
    const declared = [...readFileSync(PROFILES, "utf8").matchAll(/fpcFundingCut: '(\d+)'/g)].map(
      (m) => BigInt(m[1]!),
    )
    // dev, staging and prod: a renamed field or a fourth profile fails here rather than in a demo.
    expect(declared).toHaveLength(3)
    for (const cut of declared) expect(cut).toBe(DEMO_FPC_FUNDING_CUT)
  })
})
