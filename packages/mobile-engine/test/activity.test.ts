import {
  DEPOSIT_PHASE_COPY,
  selectFeed,
  type FeedItem,
  type PaylinkRecord,
  type PaymentRequest,
  type SipaDeposit,
  type TokenTransaction,
  type Transaction,
} from "@obsidion/front-core"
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

const NONE = { records: [], loaded: true, failed: false }

/** The feed over transfers and requests alone, as the page's feed sources give them. */
const feedOf = (rows: Transaction[], requests: PaymentRequest[]) =>
  selectFeed(
    {
      rows: { ...NONE, records: rows },
      links: NONE,
      operations: NONE,
      requests,
      requestsLoaded: true,
      deposits: NONE,
      withdrawals: { records: [], hydrated: true },
      bridgeIns: { records: [], hydrated: true },
      upgrades: { items: [], recipients: new Set(), loaded: true },
      moves: NONE,
      movesReplayed: true,
      oldVersionWithdrawals: [],
      processing: new Map(),
      rotations: [],
      catchingUp: false,
      now: 2_000,
    },
    { contacts: { rows: [], hydrated: true, failed: false }, registrations: { records: [] } },
  ).items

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
      [],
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

  it("keeps the receive that paid Receive's code in the activity, as that transfer", () => {
    const paying = transfer("in", {
      txHash: "0xp1",
      from: BOB,
      senderL2Address: BOB,
      to: ME,
      memo: "coffee",
      requestId: "code-1",
    })
    const receive = (paying as Extract<FeedItem, { kind: "tx" }>).tx as TokenTransaction
    const code = {
      id: "code-1",
      contactTag: "",
      amount: 0,
      asset: "DAI",
      direction: "outgoing",
      status: "fulfilled",
      createdAt: 500,
      kind: "link",
      unlisted: true,
      fulfillmentTxHash: "0xp1",
    } as PaymentRequest
    expect(activityItems(feedOf([receive], [code]), url, [receive])).toEqual([
      {
        id: "code-1",
        ts: 1_000,
        direction: "in",
        pending: false,
        amount: { atomic: (5n * DAI).toString(), decimals: 18 },
        tx: { hash: "0xp1", url: url("0xp1") },
        note: "coffee",
        kind: "transfer",
        state: "success",
        counterparty: { address: BOB },
      },
    ])
  })

  it("gives a created link's address only while whoever holds it can claim it", () => {
    const [open, claimed] = activityItems([link(true), link(false)], url, [])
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
      [],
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
      [],
    )
    expect(swapped).toMatchObject({ amount: { atomic: (9n * DAI).toString(), decimals: 18 } })
    expect(ownToken).toMatchObject({ amount: { atomic: (9n * usd).toString(), decimals: 6 } })
  })
})
