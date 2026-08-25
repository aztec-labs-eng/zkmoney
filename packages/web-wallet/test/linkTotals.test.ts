// @vitest-environment node
/** What a pot or group row on the Groups & Links page says once its balance has been read, and
 *  the case a device that has not discovered the escrow's notes yet must not claim: "$0.00". */
import { describe, expect, it } from "vitest"
import type { GroupStatus, SplitLinkStatus } from "@obsidion/core/types"
import {
  groupTotalOf,
  isSharedLink,
  linkRowDetail,
  potTotalOf,
} from "../src/features/paylink/linkTotals"

const DECIMALS = 6
const usd = (n: number) => BigInt(Math.round(n * 10 ** DECIMALS))

const group = (over: Partial<GroupStatus> = {}): GroupStatus => ({
  memberCount: 6,
  mode: "multisig",
  threshold: 3,
  tokenAddress: "0xtoken",
  closed: false,
  balance: usd(340),
  contributions: [{ memberIndex: 0, amount: usd(340) }],
  payouts: [],
  ...over,
})

const pot = (over: Partial<SplitLinkStatus> = {}): SplitLinkStatus => ({
  memberCount: 4,
  mode: "multisig",
  threshold: 2,
  expiresAt: 9_999_999_999n,
  tokenAddress: "0xtoken",
  settled: false,
  potTotal: usd(120),
  contributions: [{ memberIndex: 1, amount: usd(120) }],
  pendingPayouts: [],
  ...over,
})

const record = { flavor: "group" as const, detail: "6 members" }

describe("linkRowDetail", () => {
  it("puts the live balance in front of the member count", () => {
    expect(linkRowDetail(record, groupTotalOf(group()), DECIMALS)).toBe("$340 · 6 members")
    expect(
      linkRowDetail({ flavor: "split", detail: "4 members" }, potTotalOf(pot()), DECIMALS),
    ).toBe("$120 · 4 members")
  })

  it("keeps the stored detail while a row has no live read", () => {
    expect(linkRowDetail(record, undefined, DECIMALS)).toBe("6 members")
  })

  it("keeps the stored detail rather than claiming $0.00 on a device that has not synced", () => {
    const unsynced = groupTotalOf(group({ balance: 0n, contributions: [], payouts: [] }))
    expect(unsynced.state).toBe("unsynced")
    expect(linkRowDetail(record, unsynced, DECIMALS)).toBe("6 members")
  })

  it("reads a drained but ledgered group as open, not unsynced", () => {
    const drained = groupTotalOf(
      group({ balance: 0n, payouts: [{ memberIndex: 0, amount: usd(340), proposalHash: "0x1" }] }),
    )
    expect(drained.state).toBe("open")
    expect(linkRowDetail(record, drained, DECIMALS)).toBe("$0 · 6 members")
  })

  it("says a closed group is closed instead of showing a stale balance", () => {
    expect(linkRowDetail(record, groupTotalOf(group({ closed: true })), DECIMALS)).toBe(
      "Closed · 6 members",
    )
  })

  it("says a settled pot is paid out", () => {
    const settled = potTotalOf(pot({ settled: true, potTotal: 0n }))
    expect(linkRowDetail({ flavor: "split", detail: "4 members" }, settled, DECIMALS)).toBe(
      "Paid out · 4 members",
    )
  })

  it("leaves plain payment links alone", () => {
    const plain = { flavor: "direct" as const, detail: "$12.50" }
    expect(linkRowDetail(plain, groupTotalOf(group()), DECIMALS)).toBe("$12.50")
    expect(isSharedLink(plain)).toBe(false)
    expect(isSharedLink(record)).toBe(true)
  })
})
