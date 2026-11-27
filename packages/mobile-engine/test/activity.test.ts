import type {
  ContactRow,
  FeedItem,
  PaylinkRecord,
  PaymentRequest,
  SipaDeposit,
  TokenTransaction,
} from "@obsidion/front-core/headless"
import copy from "@obsidion/wallet-features/activity/activityRow.copy"
import { DEPOSIT_PHASE_COPY } from "@obsidion/wallet-features/depositPhase"
import { contactDisplayName } from "@obsidion/wallet-features/contacts/contactsView"
import { DETECTING_AMOUNT } from "@obsidion/wallet-features/flows/activity/activityRows"
import { describe, expect, it } from "vitest"
import { activityItems } from "../src/app/activity"

const ME = `0x${"1f".repeat(32)}`
const BOB = `0x${"2e".repeat(32)}`
const ZERO = `0x${"00".repeat(32)}`
const ZERO_L1 = `0x${"00".repeat(20)}` as const
const DAI = 10n ** 18n
const url = (hash: string) => `https://explorer.test/tx-effects/${hash}`
/** The name wallet-features gives the row of a link this account sent. */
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
    kind: "sent",
    state: canShare ? "awaitingClaim" : "claimed",
    canShare,
    recovery: null,
    recovering: null,
    refunded: false,
  },
  paylinkStatus: canShare ? "awaitingClaim" : "claimed",
})

const request = (role: "outgoingLink" | "outgoingContact" | "incoming"): FeedItem => ({
  id: `req-${role}`,
  ts: 4_000,
  direction: "in",
  pending: true,
  kind: "request",
  request: { id: `req-${role}`, note: "rent", contactTag: "alice" } as PaymentRequest,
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
  it("names a transfer as the web's row does: a saved contact by name, the zero address as the faucet", () => {
    const bob: ContactRow = {
      id: "bob",
      name: "Bobby",
      tag: "bob",
      address: BOB,
      addressKind: "aztec-l2",
    }
    const items = activityItems(
      [
        transfer(
          "out",
          { txHash: "0xa1", to: BOB, recipientL2Address: BOB, memo: "rent" },
          { contact: bob },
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
        title: contactDisplayName(bob),
        amount: "-$5.00",
        tx: { hash: "0xa1", url: url("0xa1") },
        note: "rent",
        state: "success",
        kind: "transfer",
        counterparty: { tag: "bob", address: BOB },
      },
      expect.objectContaining({ id: "0xa2", amount: "+$5.00", counterparty: { address: BOB } }),
      expect.objectContaining({ id: "0xa3", title: copy.counterparty.faucet, counterparty: {} }),
    ])
  })

  it("says why a transfer failed", () => {
    const [failed] = activityItems(
      [transfer("out", { txHash: "0xf1", to: BOB, status: "failed" })],
      url,
    )
    expect(failed).toMatchObject({ label: copy.status.failed })
    expect(failed).toHaveProperty("error", expect.any(String))
  })

  it("gives a created link's address only while whoever holds it can claim it", () => {
    const [open, claimed] = activityItems([link(true), link(false)], url)
    expect(open).toEqual({
      id: "link-1",
      ts: 2_000,
      direction: "out",
      pending: false,
      title: SENT_LINK,
      amount: "-$3.00",
      label: "Unclaimed",
      tx: { hash: "0xl1", url: url("0xl1") },
      note: "lunch",
      kind: "paylink",
      state: "success",
      created: true,
      url: "https://wallet.test/link#s",
      claimableUntil: 1_900_000_000,
    })
    expect(claimed).not.toHaveProperty("url")
    expect(claimed).toMatchObject({ label: "Claimed" })
  })

  it("credits only a net headed for the balance, and shows any other deposit's gross unsigned", () => {
    const net = { netAmount: (9n * DAI).toString(), fee: DAI.toString() }
    const [swept, refunded, eth, unread] = activityItems(
      [
        deposit({ phase: "claimed", ...net }),
        deposit({ phase: "recovered", ...net }),
        deposit({ phase: "funded", amount: "0.01", tokenAddress: ZERO_L1 }),
        deposit({ phase: "resolved", amount: "0" }),
      ],
      url,
    )
    expect(swept).toEqual({
      id: "dep",
      ts: 3_000,
      direction: "in",
      pending: false,
      title: copy.counterparty.deposit,
      amount: "+$9",
      kind: "deposit",
    })
    expect(refunded).toMatchObject({ label: DEPOSIT_PHASE_COPY.recovered.pill })
    expect(refunded.amount).not.toMatch(/^\+/)
    expect(eth.amount).toMatch(/ETH$/)
    expect(unread.amount).toBe(DETECTING_AMOUNT)
  })

  it("links a deposit to the L1 transfer that funded it, where the chain has an explorer", () => {
    const fundingTxHash = "0xf00d"
    const [mainnet, local] = activityItems(
      [
        deposit({ phase: "claimed", fundingTxHash, l1ChainId: 1 }),
        deposit({ phase: "claimed", fundingTxHash, l1ChainId: 31337 }),
      ],
      url,
    )
    expect(mainnet.tx).toEqual({ hash: fundingTxHash, url: "https://etherscan.io/tx/0xf00d" })
    expect(local.tx).toBeUndefined()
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
    expect(swapped).toMatchObject({ amount: "+$9" })
    expect(ownToken).toMatchObject({ amount: "+$9" })
  })

  it("lists the requests the account made, links and to contacts, and none a contact sent", () => {
    const made = [
      request("outgoingLink"),
      request("outgoingContact"),
      request("incoming"),
      paidLink(),
    ]
    expect(activityItems(made, url)).toEqual([
      {
        id: "req-outgoingLink",
        ts: 4_000,
        direction: "in",
        pending: true,
        title: copy.counterparty.requestLink,
        amount: "+$5.00",
        label: copy.status.unpaid,
        note: "rent",
        kind: "request",
        paid: false,
        link: true,
      },
      {
        id: "req-outgoingContact",
        ts: 4_000,
        direction: "in",
        pending: true,
        title: "@alice",
        amount: "+$5.00",
        label: copy.status.owesYou,
        note: "rent",
        kind: "request",
        paid: false,
        link: false,
      },
      {
        id: "req-paid",
        ts: 5_000,
        direction: "in",
        pending: false,
        title: copy.counterparty.requestLink,
        amount: "+$5.00",
        label: copy.status.paid,
        kind: "request",
        paid: true,
        link: true,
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
      title: contactDisplayName(alice),
      counterparty: { tag: "alice", address: BOB },
      tx: { hash: "0xpaid" },
    })
  })
})
