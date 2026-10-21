import { describe, expect, it } from "vitest"
import type { UnstakeLeg, UnstakeRecord } from "@obsidion/front-core"
import { unstakeAmount, unstakeBurnIds, unstakeStatus } from "../src/features/staking/UnstakeRow"

const ONE = 10n ** 18n
const leg = (over: Partial<UnstakeLeg> = {}): UnstakeLeg => ({
  kind: "now",
  escrow: "0x00000000000000000000000000000000000000aa",
  args: {} as never,
  shares: "1",
  quotedDai: (100n * ONE).toString(),
  deposits: [],
  scanFrom: "0",
  ...over,
})
const record = (over: Partial<UnstakeRecord>): UnstakeRecord => ({
  id: "u1",
  startTime: 1_000,
  stakingAccount: "0x0000000000000000000000000000000000000001",
  factory: "0x0000000000000000000000000000000000000002",
  phase: "sent",
  userOp: { key: "0", nonce: "0" },
  legs: [leg()],
  ...over,
})

describe("unstake activity row", () => {
  it("is pending at its quoted value until every part is claimed", () => {
    const sent = record({
      legs: [leg({ deposits: [{ index: "5", amount: (99n * ONE).toString() }] as never })],
    })
    expect(unstakeStatus(sent)).toBe("Pending")
    expect(unstakeAmount(sent)).toBe(100n * ONE)
  })

  it("shows what reached the balance once settled", () => {
    const done = record({
      legs: [
        leg({ settled: true, deposits: [{ index: "5", amount: (99n * ONE).toString() }] as never }),
      ],
    })
    expect(unstakeStatus(done)).toBeUndefined()
    expect(unstakeAmount(done)).toBe(99n * ONE)
  })

  it("fails only when no part was paid", () => {
    expect(unstakeStatus(record({ phase: "failed" }))).toBe("Failed")
    expect(
      unstakeStatus(record({ phase: "failed", legs: [leg({ settled: true })] })),
    ).toBeUndefined()
  })

  it("collects the burns that paid queued unstakes", () => {
    const views = [{ record: record({ withdrawalLocalId: "w1" }), tranches: new Map() }]
    expect(unstakeBurnIds(views)).toEqual(new Set(["w1"]))
  })
})
