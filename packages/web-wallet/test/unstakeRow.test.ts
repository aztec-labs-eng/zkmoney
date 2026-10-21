import { describe, expect, it } from "vitest"
import type { UnstakeLeg, UnstakeRecord } from "@obsidion/front-core"
import {
  partAmount,
  partBadge,
  partStatus,
  unstakeBurnIds,
  unstakeParts,
} from "../src/features/staking/UnstakeRow"

const ONE = 10n ** 18n
const dai = (n: bigint) => (n * ONE).toString()
const leg = (over: Partial<UnstakeLeg> = {}): UnstakeLeg => ({
  kind: "now",
  escrow: "0x00000000000000000000000000000000000000aa",
  args: {} as never,
  shares: "1",
  quotedDai: dai(100n),
  deposits: [],
  scanFrom: "0",
  ...over,
})
const queued = (over: Partial<UnstakeLeg> = {}) =>
  leg({
    kind: "finish",
    escrow: "0x00000000000000000000000000000000000000bb",
    quotedDai: dai(60n),
    ...over,
  })
const record = (over: Partial<UnstakeRecord>): UnstakeRecord => ({
  id: "u1",
  startTime: 1_000,
  stakingAccount: "0x0000000000000000000000000000000000000001",
  factory: "0x0000000000000000000000000000000000000002",
  phase: "done",
  userOp: { key: "0", nonce: "0" },
  legs: [leg()],
  ...over,
})

describe("unstake activity rows", () => {
  it("shows the now part as arrived while the queued part stays pending at its quote", () => {
    const deposit = { inboxIndex: "5", amount: dai(99n), claimed: true }
    const [now, later] = unstakeParts(
      record({ legs: [leg({ settled: true, deposits: [deposit] }), queued()] }),
    )
    expect([partBadge(now!), partStatus(now!), partAmount(now!)]).toEqual([
      "Unstake",
      undefined,
      99n * ONE,
    ])
    expect([partBadge(later!), partStatus(later!), partAmount(later!)]).toEqual([
      "Queued unstake",
      "Pending",
      60n * ONE,
    ])
  })

  it("keeps a sent now part pending until its deposit is claimed", () => {
    const deposit = { inboxIndex: "5", amount: dai(99n), claimed: false }
    const [now] = unstakeParts(record({ legs: [leg({ deposits: [deposit] })] }))
    expect(partStatus(now!)).toBe("Pending")
    expect(partAmount(now!)).toBe(99n * ONE)
  })

  it("numbers several queued parts and leaves out the paid call", () => {
    const parts = unstakeParts(
      record({ legs: [leg({ kind: "paid", quotedDai: "0" }), queued(), queued()] }),
    )
    expect(parts.map(partBadge)).toEqual(["Queued unstake 1/2", "Queued unstake 2/2"])
  })

  it("shows a failed unstake once, at its full quote", () => {
    const parts = unstakeParts(record({ phase: "failed", legs: [leg(), queued()] }))
    expect(parts).toHaveLength(1)
    expect(partStatus(parts[0]!)).toBe("Failed")
    expect(partAmount(parts[0]!)).toBe(160n * ONE)
  })

  it("collects the burns that paid queued unstakes", () => {
    const views = [{ record: record({ withdrawalLocalId: "w1" }), tranches: new Map() }]
    expect(unstakeBurnIds(views)).toEqual(new Set(["w1"]))
  })
})
