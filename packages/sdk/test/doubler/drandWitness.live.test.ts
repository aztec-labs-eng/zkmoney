import { describe, expect, it } from "vitest"
import { computeSettleWitness, fetchBeacon } from "../../src/services/doubler/drandWitness.js"

// Reads api.drand.sh. Run by hand: pnpm exec vitest run --config vitest.sandbox.config.ts
// test/doubler/drandWitness.live.test.ts
describe("drand evmnet relay", () => {
  it("serves a round the witness accepts", async () => {
    const info = (await (
      await fetch("https://api.drand.sh/v2/beacons/evmnet/rounds/latest")
    ).json()) as {
      round: number
    }
    const round = BigInt(info.round)
    const beacon = await fetchBeacon(round)
    expect(computeSettleWitness(beacon).round).toBe(round)
  })
})
