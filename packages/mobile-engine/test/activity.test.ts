import {
  DEPOSIT_PHASE_COPY,
  type ContactRow,
  type FeedItem,
  type PaylinkRecord,
  type PaymentRequest,
  type SipaDeposit,
  type TokenTransaction,
} from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { activityItems } from "../src/app/activity"

const ME = `0x${"1f".repeat(32)}`
const BOB = `0x${"2e".repeat(32)}`
const ZERO = `0x${"00".repeat(32)}`
const DAI = 10n ** 18n
const url = (hash: string) => `https://explorer.test/tx-effects/${hash}`
/** The title front-core's row view gives a link this account made. */
const SENT_LINK = "Sent via paylink"

const transfer = (direction: "in" | "out", tx: Partial<TokenTransaction>, over = {}): FeedItem => ({
  id: tx.txHash!,
  ts: 1_000,
  direction,
  pending: false,
  kind: "tx",
  amount: { atomic: 5n * DAI, decimals: 18 },
  tx: {
    id: tx.txHash!,
    action: direction === "out" ? "send" : "receive",
    status: "success",
    timestamp: 1_000,
    amountAtomic: 5n * DAI,
    token: {
      address: "0xd",
      name: "DAI",
      symbol: "DAI",
      decimals: 18,
      logo: "",
      amount: 5,
      price: 1,
    },
    ...tx,
  } as TokenTransaction,
  ...over,
})

const link = (canShare: boolean): FeedItem => ({
  id: "link-1",
  ts: 2_000,
  direction: "out",
  pending: false,
  kind: "link",
  link: {
    id: "link-1",
    timestamp: 2_000,
    txHash: "0xl1",
    amountAtomic: 3n * DAI,
    flavor: "direct",
    payToEmailSecret: "",
    paylink: "https://wallet.test/link#s",
    memo: "lunch",
    untilClaimable: 1_900_000_000,
  } as PaylinkRecord,
  funding: "settled",
  amount: { atomic: 3n * DAI, decimals: 18 },
  view: {
    title: SENT_LINK,
    statusLabel: canShare ? "Unclaimed" : "Claimed",
    canShare,
    recovery: null,
    recovering: null,
    refunded: false,
  },
  paylinkStatus: canShare ? "awaitingClaim" : "claimed",
})

const request = (role: "outgoingLink" | "incoming"): FeedItem => ({
  id: `req-${role}`,
  ts: 4_000,
  direction: "in",
  pending: true,
  kind: "request",
  request: { id: `req-${role}`, note: "rent" } as PaymentRequest,
  role,
  amount: { atomic: 5n * DAI, decimals: 18 },
  detected: false,
})

const paidLink = (fulfillmentTxHash?: string): FeedItem => ({
  id: "req-paid",
  ts: 5_000,
  direction: "in",
  pending: false,
  kind: "paidLink",
  request: { id: "req-paid", fulfillmentTxHash } as PaymentRequest,
  amount: { atomic: 5n * DAI, decimals: 18 },
})

const deposit = (record: Partial<SipaDeposit>): FeedItem =>
  ({
    id: "dep",
    ts: 3_000,
    direction: "in",
    pending: false,
    kind: "deposit",
    record: { sipaAddress: "0xs", amount: "10", tokenSymbol: "DAI", ...record } as SipaDeposit,
    intent: "deposit",
    offer: null,
  } as FeedItem)

describe("activityItems", () => {
  it("names a transfer by the name the chain verified, else by its address, and the zero address as the faucet", () => {
    const items = activityItems(
      [
        transfer(
          "out",
          { txHash: "0xa1", to: BOB, recipientL2Address: BOB, memo: "rent" },
          {
            contact: { id: "bob", name: "bob", tag: "bob", address: BOB, addressKind: "aztec-l2" },
          },
        ),
        transfer("in", { txHash: "0xa2", from: BOB, senderL2Address: BOB, to: "ada" }),
        transfer("in", { txHash: "0xa3", from: ZERO, senderL2Address: ZERO, to: ME }),
        { id: "reg", ts: 0, direction: "in", pending: true, kind: "registration" },
      ],
      url,
    )
    expect(items).toEqual([
      {
        id: "0xa1",
        ts: 1_000,
        direction: "out",
        pending: false,
        amount: { atomic: (5n * DAI).toString(), decimals: 18 },
        tx: { hash: "0xa1", url: url("0xa1") },
        note: "rent",
        state: "success",
        kind: "transfer",
        counterparty: { tag: "bob", address: BOB },
      },
      expect.objectContaining({ id: "0xa2", counterparty: { address: BOB } }),
      expect.objectContaining({ id: "0xa3", counterparty: { faucet: true } }),
    ])
  })

  it("gives a created link's address only while whoever holds it can claim it", () => {
    const [open, claimed] = activityItems([link(true), link(false)], url)
    expect(open).toEqual({
      id: "link-1",
      ts: 2_000,
      direction: "out",
      pending: false,
      amount: { atomic: (3n * DAI).toString(), decimals: 18 },
      tx: { hash: "0xl1", url: url("0xl1") },
      note: "lunch",
      kind: "paylink",
      state: "success",
      created: true,
      title: SENT_LINK,
      label: "Unclaimed",
      url: "https://wallet.test/link#s",
      claimableUntil: 1_900_000_000,
    })
    expect(claimed).not.toHaveProperty("url")
    expect(claimed).toMatchObject({ label: "Claimed" })
  })

  it("credits a deposit's net once its fee is known, and shows what never reaches the balance as gross", () => {
    const [swept, failed, unread] = activityItems(
      [
        deposit({ phase: "claimed", netAmount: (9n * DAI).toString(), fee: DAI.toString() }),
        deposit({ phase: "failed" }),
        deposit({ phase: "resolved", amount: "0" }),
      ],
      url,
    )
    expect(swept).toEqual({
      id: "dep",
      ts: 3_000,
      direction: "in",
      pending: false,
      amount: { atomic: (9n * DAI).toString(), decimals: 18 },
      kind: "deposit",
    })
    expect(failed).toMatchObject({
      amount: { atomic: (10n * DAI).toString(), decimals: 18 },
      label: DEPOSIT_PHASE_COPY.failed.pill,
      gross: true,
    })
    expect(unread).not.toHaveProperty("amount")
  })

  it("reads a deposit's amounts in its own token's units", () => {
    const usd = 10n ** 6n
    const [swapped, ownToken] = activityItems(
      [
        deposit({
          phase: "claimed",
          netAmount: (9n * DAI).toString(),
          fee: DAI.toString(),
          rowToken: "0xdai",
          tokenDecimals: 6,
        }),
        deposit({
          phase: "claimed",
          netAmount: (9n * usd).toString(),
          fee: usd.toString(),
          tokenDecimals: 6,
        }),
      ],
      url,
    )
    expect(swapped).toMatchObject({ amount: { atomic: (9n * DAI).toString(), decimals: 18 } })
    expect(ownToken).toMatchObject({ amount: { atomic: (9n * usd).toString(), decimals: 6 } })
  })

  it("lists the request links the account made, unpaid or paid, and no request to a contact", () => {
    expect(activityItems([request("outgoingLink"), request("incoming"), paidLink()], url)).toEqual([
      {
        id: "req-outgoingLink",
        ts: 4_000,
        direction: "in",
        pending: true,
        amount: { atomic: (5n * DAI).toString(), decimals: 18 },
        note: "rent",
        kind: "request",
        paid: false,
      },
      {
        id: "req-paid",
        ts: 5_000,
        direction: "in",
        pending: false,
        amount: { atomic: (5n * DAI).toString(), decimals: 18 },
        kind: "request",
        paid: true,
      },
    ])
  })

  it("lists a link paid by a receive it holds as that transfer, with its payer and hash", () => {
    // Alice is saved by her address, and her transfer carries no name.
    const receive = transfer("in", { txHash: "0xpaid", from: BOB, senderL2Address: BOB })
    if (receive.kind !== "tx") throw new Error("not a transfer")
    const alice: ContactRow = {
      id: "alice",
      name: "Alice",
      tag: "alice",
      address: BOB,
      addressKind: "aztec-l2",
    }
    const [paid] = activityItems([paidLink("0xPAID")], url, {
      rows: [receive.tx],
      contacts: [alice],
    })
    expect(paid).toMatchObject({
      // The request's id, so a sheet open on it while unpaid follows it.
      id: "req-paid",
      kind: "transfer",
      counterparty: { tag: "alice", address: BOB },
      tx: { hash: "0xpaid" },
    })
  })
})
