import { describe, expect, it } from "vitest"
import { PaylinkActionEnum } from "@obsidion/core/constants"
import { depositAttribution, type ContactRow, type Transaction } from "@obsidion/front-core"
import {
  buildActivityRows,
  linkFragmentOf,
  mergePaylinkLiveStatus,
} from "../src/ui/screens/activityView"

const L2_ADDR = "0x" + "0a".repeat(32)
const OTHER_L2 = "0x" + "0c".repeat(32)
const ZERO_L2 = "0x" + "00".repeat(32)
const ETH_ADDR = "0x1111111111111111111111111111111111111111"

const alice: ContactRow = {
  id: "alice",
  name: "Alice",
  tag: "alice",
  address: L2_ADDR,
  addressKind: "aztec-l2",
}

const coldWallet: ContactRow = {
  id: `l1:rainbow:${ETH_ADDR}`,
  name: "My cold wallet",
  tag: "0x1111...1111",
  address: ETH_ADDR,
  addressKind: "ethereum-l1",
}

function directory(rows: ContactRow[]) {
  return {
    contacts: rows,
    lookup: (idOrTag: string) => rows.find((c) => c.id === idOrTag || c.tag === idOrTag),
    lookupByAddress: (address: string) => {
      const needle = address.toLowerCase()
      return rows.find((c) => c.addressKind !== "ethereum-l1" && c.address.toLowerCase() === needle)
    },
  }
}

const token = { name: "Bold", symbol: "BOLD", amount: 25, price: 1 }

const send = (to: string, over: Partial<Transaction> = {}): Transaction =>
  ({
    action: "send",
    token,
    to,
    timestamp: 1000,
    status: "success",
    txHash: "0x" + "1".repeat(64),
    ...over,
  } as Transaction)

const receive = (from: string, over: Record<string, unknown> = {}): Transaction =>
  ({
    action: "receive",
    token,
    from,
    timestamp: 2000,
    status: "success",
    txHash: "0x" + "2".repeat(64),
    ...over,
  } as Transaction)

describe("buildActivityRows — counterparty enrichment", () => {
  it("shows the saved contact name and attaches the contact for a send to a saved address", () => {
    const [row] = buildActivityRows([send(L2_ADDR)], directory([alice]))
    expect(row.counterparty).toBe("Alice")
    expect(row.contact).toBe(alice)
    expect(row.amount).toBe("-$25.00")
  })

  it("resolves a bare-tag receive and a decorated-tag receive to the same contact", () => {
    const dir = directory([alice])
    const [bare] = buildActivityRows([receive("alice")], dir)
    const [decorated] = buildActivityRows([receive("@alice.zk.money")], dir)
    expect(bare.contact).toBe(alice)
    expect(decorated.contact).toBe(alice)
    expect(bare.counterparty).toBe("Alice")
    expect(decorated.counterparty).toBe("Alice")
  })

  it("resolves a receive by senderL2Address when `from` carries an unsaved label", () => {
    const [row] = buildActivityRows(
      [receive("someone", { senderL2Address: L2_ADDR })],
      directory([alice]),
    )
    expect(row.contact).toBe(alice)
    expect(row.counterparty).toBe("Alice")
  })

  it("an L1 contact never matches an L2 counterparty (address shapes differ)", () => {
    const [row] = buildActivityRows([send(OTHER_L2)], directory([coldWallet]))
    expect(row.contact).toBeUndefined()
  })
})

describe("buildActivityRows — unsaved fallbacks (mobile parity)", () => {
  it("truncates an unsaved send address and passes an unsaved tag through raw", () => {
    const dir = directory([])
    const [addrRow] = buildActivityRows([send(OTHER_L2)], dir)
    expect(addrRow.counterparty).toBe("0x0c0c...0c0c0c")
    const [tagRow] = buildActivityRows([receive("bob")], dir)
    expect(tagRow.counterparty).toBe("bob")
  })

  it("labels a zero-address receive Faucet and an unknown-address receive Private Money", () => {
    const dir = directory([])
    const [faucet] = buildActivityRows([receive(ZERO_L2)], dir)
    expect(faucet.counterparty).toBe("Faucet")
    const [unknown] = buildActivityRows([receive(OTHER_L2)], dir)
    expect(unknown.counterparty).toBe("Private Money")
  })
})

describe("buildActivityRows — row projection", () => {
  it("labels paylink and faucet rows and signs their amounts like mobile", () => {
    const rows = buildActivityRows(
      [
        send(L2_ADDR, {
          action: PaylinkActionEnum.PAY,
          emailPaymentAction: PaylinkActionEnum.PAY,
        } as never),
        receive("x", { action: "faucet", from: undefined }),
      ],
      directory([]),
    )
    const paylink = rows.find((r) => r.counterparty === "Sent via link")
    expect(paylink?.amount).toBe("-$25.00")
    expect(paylink?.avatarIcon).toBe("link")
    const faucet = rows.find((r) => r.counterparty === "Faucet drip")
    expect(faucet?.amount).toBe("+$25.00")
  })

  it("filters non-activity rows and sorts newest first", () => {
    const creation = { action: "create_account", timestamp: 3000, status: "success", txHash: "" }
    const rows = buildActivityRows(
      [send(L2_ADDR), receive("bob"), creation as unknown as Transaction],
      directory([]),
    )
    expect(rows).toHaveLength(2)
    expect(rows[0].id).toBe("0x" + "2".repeat(64))
  })

  it("marks pending and failed rows", () => {
    const [pending] = buildActivityRows([send(L2_ADDR, { status: "pending" })], directory([]))
    expect(pending.statusLabel).toBe("Pending")
    const [failed] = buildActivityRows([send(L2_ADDR, { status: "failed" })], directory([]))
    expect(failed.statusLabel).toBe("Failed")
  })

  it("exposes the claim URL and row-derived status on creator paylink rows only", () => {
    const nowSec = 1_800_000_000
    const rows = buildActivityRows(
      [
        send(L2_ADDR, {
          action: PaylinkActionEnum.PAY,
          emailPaymentAction: PaylinkActionEnum.PAY,
          paylink: "https://wallet.example/link#frag",
          untilClaimable: nowSec + 60,
        } as never),
        send(L2_ADDR, {
          action: PaylinkActionEnum.CLAIM,
          emailPaymentAction: PaylinkActionEnum.CLAIM,
          txHash: "0x" + "3".repeat(64),
        } as never),
      ],
      directory([]),
      nowSec,
    )
    const pay = rows.find((r) => r.counterparty === "Sent via link")!
    const claim = rows.find((r) => r.counterparty === "Received via link")!
    expect(pay.paylink).toBe("https://wallet.example/link#frag")
    expect(pay.paylinkStatus).toBe("awaitingClaim")
    expect(pay.txHash).toBe("0x" + "1".repeat(64))
    expect(claim.paylink).toBeUndefined()
    expect(claim.paylinkStatus).toBeUndefined()
  })

  it("derives expired/claimed paylink status from row fields", () => {
    const nowSec = 1_800_000_000
    const pay = (over: object) =>
      send(L2_ADDR, {
        action: PaylinkActionEnum.PAY,
        emailPaymentAction: PaylinkActionEnum.PAY,
        paylink: "https://x/link#f",
        ...over,
      } as never)
    const [expired] = buildActivityRows(
      [pay({ untilClaimable: nowSec - 1 })],
      directory([]),
      nowSec,
    )
    expect(expired.paylinkStatus).toBe("expired")
    const [claimed] = buildActivityRows([pay({ isClaimed: true })], directory([]), nowSec)
    expect(claimed.paylinkStatus).toBe("claimed")
  })
})

describe("paylink detail helpers", () => {
  it("linkFragmentOf extracts the reconstruction fragment", () => {
    expect(linkFragmentOf("https://x/link#abc")).toBe("abc")
    expect(linkFragmentOf("https://x/link")).toBeNull()
    expect(linkFragmentOf("https://x/link#")).toBeNull()
  })

  it("mergePaylinkLiveStatus folds the chain check into the row status", () => {
    expect(mergePaylinkLiveStatus("awaitingClaim", "claimed")).toBe("claimed")
    expect(mergePaylinkLiveStatus("awaitingClaim", "unclaimed")).toBe("awaitingClaim")
    // A refund consumes the same note as a claim — note-gone must not read as Claimed.
    expect(mergePaylinkLiveStatus("refunded", "claimed")).toBe("refunded")
    expect(mergePaylinkLiveStatus("migrated", "claimed")).toBe("migrated")
    expect(mergePaylinkLiveStatus("expired", "unclaimed")).toBe("expired")
    expect(mergePaylinkLiveStatus("expired", "claimed")).toBe("claimed")
  })
})

describe("depositAttribution", () => {
  const base = {
    sipaAddress: "0xdead",
    recipientL2Address: "0xaa",
    messageSecret: "0x1",
    recipientHash: "0x2",
    recoveryAddress: "0x3",
    l1ChainId: 11155111,
    amount: "25",
    tokenSymbol: "BOLD",
    phase: "claimed" as const,
    startTime: 1,
  }

  it("prefers the on-chain Transfer sender over the session wallet", () => {
    expect(
      depositAttribution({
        ...base,
        fundingFromAddress: "0x1111111111111111111111111111111111111111",
        fundingTxHash: `0x${"ab".repeat(32)}`,
        walletAddress: "0x2222222222222222222222222222222222222222",
      } as never),
    ).toEqual({
      funder: "0x1111111111111111111111111111111111111111",
      fundingTxHash: `0x${"ab".repeat(32)}`,
    })
  })

  it("falls back to the session wallet when the Transfer has not been read yet", () => {
    expect(depositAttribution({ ...base, walletAddress: "0x22" } as never)).toEqual({
      funder: "0x22",
      fundingTxHash: undefined,
    })
  })
})
