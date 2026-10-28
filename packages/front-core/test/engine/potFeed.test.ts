import { describe, expect, it } from "vitest"
import { PaylinkActionEnum } from "@obsidion/core/constants"
import type { SIPADepositRecord } from "../../src/core/services/deposits/SIPADepositStore"
import type { SavingsMoveRecord } from "../../src/core/services/savings/types"
import {
  isOwnPotDeposit,
  matchesFilter,
  selectFeed,
  type FeedContext,
  type FeedItem,
  type PotFeed,
} from "../../src/engine/activityFeed"
import type { Transaction } from "../../src/types/transactions"

const NOW = 1_800_000_000_000
const E18 = 10n ** 18n
const POT = "0x" + "9b".repeat(32)
const token = {
  address: "0xt",
  name: "DAI",
  symbol: "DAI",
  decimals: 18,
  logo: "",
  amount: 0,
  price: 1,
}

const tx = (over: Record<string, unknown>): Transaction =>
  ({
    id: (over.txHash as string) ?? "op",
    token,
    amountAtomic: 25n * E18,
    timestamp: NOW - 1000,
    status: "success",
    txHash: "0xaa",
    ...over,
  } as unknown as Transaction)

const potDeposit = (potMember: number, over: Partial<SIPADepositRecord> = {}) =>
  ({
    sipaAddress: `0x${potMember}a`.padEnd(42, "0"),
    phase: "claimed",
    amount: "40",
    netAmount: (40n * E18).toString(),
    fee: "0",
    startTime: NOW - 2000,
    intent: "pot",
    potFragment: "frag",
    potMember,
    ...over,
  } as SIPADepositRecord)

const pots = (over: Partial<PotFeed> = {}): PotFeed => ({
  pots: [{ potAddress: POT, fragment: "frag", name: "Ski trip", secret: "0x77" }],
  money: [],
  started: [],
  runReason: new Map(),
  settled: new Map(),
  loaded: true,
  ...over,
})

function feedOf(
  over: {
    rows?: Transaction[]
    deposits?: SIPADepositRecord[]
    moves?: SavingsMoveRecord[]
    pots?: PotFeed
  } = {},
  ctx: Partial<FeedContext> = {},
) {
  return selectFeed(
    {
      rows: { records: over.rows ?? [], loaded: true, failed: false },
      requests: [],
      deposits: { records: over.deposits ?? [], hydrated: true },
      withdrawals: { records: [], hydrated: true },
      upgrades: { items: [], recipients: new Set(), loaded: true },
      moves: { records: over.moves ?? [], hydrated: true },
      oldVersionWithdrawals: [],
      processing: new Map(),
      refunding: new Set(),
      catchingUp: false,
      now: NOW,
      pots: over.pots ?? pots(),
    },
    {
      contacts: { rows: [], hydrated: true, failed: false },
      registrations: { records: [] },
      // This account sits in slot 1 of the pot "frag" names.
      potSlot: (fragment) =>
        fragment === "frag" ? { name: "Ski trip", memberIndex: 1 } : undefined,
      ...ctx,
    },
  )
}

type Of<K extends FeedItem["kind"]> = Extract<FeedItem, { kind: K }>
const txItem = (feed: ReturnType<typeof feedOf>) => feed.items[0] as Of<"tx">

describe("pot transfers", () => {
  it("files a shared-balance row as pot money with no claim lifecycle", () => {
    const feed = feedOf({
      rows: [
        tx({
          action: PaylinkActionEnum.PAY,
          emailPaymentAction: PaylinkActionEnum.PAY,
          flavor: "split",
          txHash: "0x1",
          payToEmailSecret: "0x77",
        }),
        tx({
          action: PaylinkActionEnum.CLAIM,
          emailPaymentAction: PaylinkActionEnum.CLAIM,
          flavor: "split",
          txHash: "0x2",
          timestamp: NOW - 5000,
        }),
      ],
    })
    const [add, payout] = feed.items as Of<"tx">[]
    expect(add.pot).toEqual({ name: "Ski trip", fragment: "frag", role: "add" })
    expect(payout.pot).toEqual({ name: undefined, fragment: undefined, role: "payout" })
    expect(feed.items.every((i) => !(i as Of<"tx">).link && !(i as Of<"tx">).paylinkStatus)).toBe(
      true,
    )
    expect(add.pending).toBe(false)
  })

  it("files a scanned send to the pot's address as an add", () => {
    const feed = feedOf({ rows: [tx({ action: "send", to: POT })] })
    expect(txItem(feed).pot).toEqual({ name: "Ski trip", fragment: "frag", role: "add" })
  })

  it("names a receive from the pot by what this device's run paid", () => {
    const receive = tx({ action: "receive", from: POT, senderL2Address: POT, txHash: "0xAB" })
    const known = feedOf({
      rows: [receive],
      pots: pots({ runReason: new Map([["0xab", "refund"]]) }),
    })
    expect(txItem(known).pot?.role).toBe("refund")
    expect(txItem(known).contact).toBeUndefined()
    expect(txItem(feedOf({ rows: [receive] })).pot?.role).toBe("unknown")
  })

  it("says which group a transfer settled", () => {
    const send = tx({ action: "send", to: "0x" + "11".repeat(32), txHash: "0xCD" })
    const feed = feedOf({
      rows: [send],
      pots: pots({ settled: new Map([["0xcd", { groupId: "g1", name: "Flat" }]]) }),
    })
    expect(txItem(feed).group).toEqual({ groupId: "g1", name: "Flat" })
    expect(txItem(feed).pot).toBeUndefined()
  })
})

describe("pot deposits", () => {
  it("lists only this member's own add, as money out under the pot", () => {
    const feed = feedOf({ deposits: [potDeposit(1), potDeposit(0)] })
    expect(feed.items).toHaveLength(1)
    expect(feed.items[0]).toMatchObject({
      kind: "deposit",
      intent: "pot",
      direction: "out",
      pot: { fragment: "frag", name: "Ski trip" },
    })
    expect(isOwnPotDeposit(potDeposit(1), 1)).toBe(true)
    expect(isOwnPotDeposit(potDeposit(1), undefined)).toBe(false)
  })

  it("never counts a pot deposit or a move to a pot as arriving", () => {
    const feed = feedOf({
      deposits: [potDeposit(1, { phase: "pendingClaim", netAmount: (39n * E18).toString() })],
    })
    expect(feed.arriving).toEqual({ main: 0n, savings: 0n })
  })

  it("keeps moves to a pot out of the Savings export", () => {
    const move = {
      withdrawalLocalId: "m",
      direction: "in",
      startTime: NOW,
      pot: { fragment: "frag" },
    }
    const feed = feedOf({ moves: [move as unknown as SavingsMoveRecord] })
    expect(feed.savingsCsv.moves).toEqual([])
  })
})

describe("pot records", () => {
  it("lists what a pot paid in and an add from Ethereum, and the pots this browser started", () => {
    const feed = feedOf({
      pots: pots({
        money: [
          {
            kind: "payout",
            id: "payout:1",
            at: NOW - 100,
            potName: "Ski trip",
            fragment: "frag",
            amount: "1",
          },
          {
            kind: "ethAdd",
            id: "ethAdd:1",
            at: NOW - 200,
            potName: "Rent",
            amount: "1",
            escrow: "0xee",
          },
        ],
        started: [{ fragment: "f1", name: "Flat", at: NOW - 300 }],
      }),
    })
    expect(feed.items.map((i) => `${i.kind}:${i.direction}`)).toEqual([
      "potMoney:in",
      "potMoney:out",
      "potStarted:out",
    ])
  })

  it("lists a started pot under All only", () => {
    const started = {
      id: "s",
      ts: 0,
      direction: "out" as const,
      pending: false,
      kind: "potStarted",
    }
    expect(matchesFilter(started, "All")).toBe(true)
    expect(matchesFilter(started, "Sent")).toBe(false)
    expect(matchesFilter(started, "Received")).toBe(false)
  })

  it("waits for the pot records before the feed reads hydrated", () => {
    expect(feedOf({ pots: pots({ loaded: false }) }).hydrated).toBe(false)
  })
})
