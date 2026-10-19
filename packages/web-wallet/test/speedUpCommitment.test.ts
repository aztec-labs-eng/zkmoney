/**
 * What a withdrawal has already committed to its epoch, which decides whether another prover tip
 * buys anything. The relayer adds up the tips of every claim its partial proof captures, so a
 * second full tip on an epoch that is already paid for buys nothing at all.
 */
import { describe, expect, it } from "vitest"
import { speedUpCommitment, type SpeedUpSibling } from "../src/features/withdraw/speedUpPending"

const parent = { localId: "w1", proverTip: undefined as string | undefined }
const child = (over: Partial<SpeedUpSibling> = {}): SpeedUpSibling => ({
  speedUpOf: "w1",
  proverTip: "100",
  phase: "l2_mined",
  ...over,
})

describe("speedUpCommitment", () => {
  it("counts nothing for a withdrawal that never tipped", () => {
    expect(speedUpCommitment(parent, [])).toEqual({ committed: 0n, inFlight: false })
  })

  it("counts the burn's own tip, so a withdrawal sent as Faster is already committed", () => {
    expect(speedUpCommitment({ ...parent, proverTip: "250" }, []).committed).toBe(250n)
  })

  it("adds the tips of speed-up burns sent for it", () => {
    const { committed } = speedUpCommitment({ ...parent, proverTip: "250" }, [
      child({ proverTip: "100" }),
      child({ proverTip: "40" }),
    ])
    expect(committed).toBe(390n)
  })

  it("ignores a failed speed-up burn, which spent nothing", () => {
    expect(speedUpCommitment(parent, [child({ phase: "failed" })]).committed).toBe(0n)
  })

  it("ignores speed-up burns sent for a different withdrawal", () => {
    expect(speedUpCommitment(parent, [child({ speedUpOf: "w2" })]).committed).toBe(0n)
  })

  it("reports a pre-mine speed-up burn as in flight", () => {
    // Where it lands is still open, and that moves what the proof costs.
    expect(speedUpCommitment(parent, [child({ phase: "submitting" })]).inFlight).toBe(true)
    expect(speedUpCommitment(parent, [child({ phase: "l2_mined" })]).inFlight).toBe(false)
  })

  it("does not treat a failed burn as in flight", () => {
    expect(speedUpCommitment(parent, [child({ phase: "failed" })]).inFlight).toBe(false)
  })
})
