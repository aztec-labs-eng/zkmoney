// @vitest-environment node
/** What a pot row on the Groups and pots page says once its balance has been read, and the case a
 *  device that has not discovered the escrow's notes yet must not claim: "$0.00". */
import { describe, expect, it } from "vitest"
import type { SplitLinkStatus } from "@obsidion/core/types"
import { isSharedLink, linkRowDetail, potTotalOf } from "../../../../src/features/paylink/linkTotals"

const DECIMALS = 6
const usd = (n: number) => BigInt(Math.round(n * 10 ** DECIMALS))

const pot = (over: Partial<SplitLinkStatus> = {}): SplitLinkStatus => ({
  memberCount: 4,
  mode: "multisig",
  threshold: 2,
  expiresAt: 9_999_999_999n,
  tokenAddress: "0xtoken",
  arrivalPortal: "0x0000000000000000000000000000000000000000",
  ended: null,
  settled: false,
  slots: [],
  approvedActions: 0,
  potTotal: usd(120),
  held: 0n,
  contributions: [{ memberIndex: 1, amount: usd(120) }],
  pendingPayouts: [],
  ...over,
})

const record = { flavor: "split" as const, detail: "4 members" }

describe("linkRowDetail", () => {
  it("puts the live balance in front of the member count", () => {
    expect(linkRowDetail(record, potTotalOf(pot()), DECIMALS)).toBe("$120 · 4 members")
  })

  it("keeps the stored detail while a row has no live read", () => {
    expect(linkRowDetail(record, undefined, DECIMALS)).toBe("4 members")
  })

  it("keeps the stored detail rather than claiming $0.00 on a device that has not synced", () => {
    const unsynced = potTotalOf(pot({ potTotal: 0n, contributions: [], pendingPayouts: [] }))
    expect(unsynced.state).toBe("unsynced")
    expect(linkRowDetail(record, unsynced, DECIMALS)).toBe("4 members")
  })

  it("reads a drained but ledgered pot as open, not unsynced", () => {
    const drained = potTotalOf(
      pot({ potTotal: 0n, pendingPayouts: [{ memberIndex: 0, amount: usd(120) }] }),
    )
    expect(drained.state).toBe("open")
    expect(linkRowDetail(record, drained, DECIMALS)).toBe("$0 · 4 members")
  })

  it("says a settled pot is paid out", () => {
    const settled = potTotalOf(pot({ settled: true, potTotal: 0n }))
    expect(linkRowDetail(record, settled, DECIMALS)).toBe("Paid out · 4 members")
  })

  it("leaves plain payment links alone", () => {
    const plain = { flavor: "direct" as const, detail: "$12.50" }
    expect(linkRowDetail(plain, potTotalOf(pot()), DECIMALS)).toBe("$12.50")
    expect(isSharedLink(plain)).toBe(false)
    expect(isSharedLink(record)).toBe(true)
  })
})
