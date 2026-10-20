import { describe, expect, it } from "vitest"
import type { UnstakeLeg, UnstakeRecord } from "@obsidion/front-core"
import { UNSTAKE_SLOW_MS, unstakeLines, unstakeWaitDays } from "../src/features/staking/unstakeCopy"

const ONE = 10n ** 18n
const leg = (
  kind: UnstakeLeg["kind"],
  escrow: `0x${string}`,
  over: Partial<UnstakeLeg> = {},
): UnstakeLeg => ({
  kind,
  escrow,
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
  legs: [],
  ...over,
})
const A = "0x00000000000000000000000000000000000000aa"
const B = "0x00000000000000000000000000000000000000bb"

describe("unstakeWaitDays", () => {
  it("rounds the exit delay up to whole days and adds one", () => {
    expect(unstakeWaitDays(172_800n)).toBe(3)
    expect(unstakeWaitDays(829_440n)).toBe(11)
  })
})

describe("unstakeLines", () => {
  it("shows the now part, then a slow now part with a retry", () => {
    const view = { record: record({ legs: [leg("now", A)] }), tranches: new Map() }
    expect(unstakeLines(view, 2_000)[0]!.text).toBe("Unstaking $100.00 · usually under an hour")
    const slow = unstakeLines(view, 1_000 + UNSTAKE_SLOW_MS + 1)[0]!
    expect(slow.retry).toBe(true)
  })

  it("shows the DAI once claimed", () => {
    const done = leg("now", A, {
      settled: true,
      deposits: [{ inboxIndex: "1", amount: (99n * ONE).toString(), claimed: true }],
    })
    expect(
      unstakeLines(
        { record: record({ phase: "done", legs: [done] }), tranches: new Map() },
        2_000,
      )[0]!.text,
    ).toBe("$99.00 added to your balance")
  })

  it("shows a queued part waiting, with how many are ahead, then paying out", () => {
    const view = (state: "waiting" | "paying") => ({
      record: record({ legs: [leg("paid", A), leg("finish", B)] }),
      tranches: new Map([[B, state === "waiting" ? { state, ahead: 2 } : { state }]]) as never,
    })
    const waiting = unstakeLines(view("waiting"), 2_000, 3)
    expect(waiting[0]!.text).toBe("Joining the queue · about 40 min")
    expect(waiting[1]!.text).toBe(
      "Waiting for a validator to exit · at least 3 days · 2 ahead of you",
    )
    expect(unstakeLines(view("paying"), 2_000)[1]!.text).toBe(
      "Your AZTEC is being sold and sent to your balance",
    )
  })

  it("says a failed unstake left the stake unchanged and hides its queued parts", () => {
    const lines = unstakeLines(
      {
        record: record({ phase: "failed", legs: [leg("now", A), leg("finish", B)] }),
        tranches: new Map(),
      },
      2_000,
    )
    expect(lines).toHaveLength(1)
    expect(lines[0]!.text).toContain("your stake is unchanged")
  })
})
