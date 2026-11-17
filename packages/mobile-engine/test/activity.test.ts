import { L1_CHAIN_ID } from "@obsidion/core/constants"
import {
  DEPOSIT_PHASE_COPY,
  selectFeed,
  WITHDRAWAL_FUNDS_UNSENT,
  WITHDRAWAL_PHASE_COPY,
  type FeedItem,
  type PaylinkRecord,
  type SipaDeposit,
  type TokenTransaction,
  type WithdrawalRecord,
  withdrawalFailureText,
} from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import { activityItems } from "../src/app/activity"

const ME = `0x${"1f".repeat(32)}`
const BOB = `0x${"2e".repeat(32)}`
const ZERO = `0x${"00".repeat(32)}`
const DAI = 10n ** 18n
const url = (hash: string) => `https://explorer.test/tx-effects/${hash}`
const L1 = L1_CHAIN_ID.SEPOLIA
/** The feed's wall time, which only a withdrawal's wait reads. */
const AT = 0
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
      L1,
      AT,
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
    const [open, claimed] = activityItems([link(true), link(false)], url, L1, AT)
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
      L1,
      AT,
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
      L1,
      AT,
    )
    expect(swapped).toMatchObject({ amount: { atomic: (9n * DAI).toString(), decimals: 18 } })
    expect(ownToken).toMatchObject({ amount: { atomic: (9n * usd).toString(), decimals: 6 } })
  })
})

describe("activityItems' withdrawals", () => {
  const NOW = 1_800_000_000_000
  const HOUR = 3_600_000
  const TO = "0x00000000000000000000000000000000000000b0"
  const BURN = `0x${"b1".repeat(32)}` as const
  const RELEASE = `0x${"e1".repeat(32)}` as const
  const GROUP = `0x${"9a".repeat(16)}` as const
  const FIGURE = { atomic: ((125n * DAI) / 10n).toString(), decimals: 18 }
  const record = (over: Partial<WithdrawalRecord>): WithdrawalRecord => ({
    localId: "wdraw_1",
    recipient: TO,
    recipientProvenance: "saved-recipient",
    recipientAlias: "savings",
    amount: "12.5",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    phase: "submitting",
    startTime: NOW - 60_000,
    ...over,
  })
  const empty = { records: [], loaded: true, failed: false }
  /** The account's withdrawals as the page lists them: through front-core's feed, then the mapping. */
  const listed = (withdrawals: WithdrawalRecord[], l1ChainId: number = L1) =>
    activityItems(
      selectFeed(
        {
          rows: empty,
          links: empty,
          operations: empty,
          requests: [],
          requestsLoaded: true,
          deposits: empty,
          withdrawals: { records: withdrawals, hydrated: true },
          bridgeIns: { records: [], hydrated: true },
          upgrades: { items: [], recipients: new Set(), loaded: true },
          moves: empty,
          movesReplayed: true,
          oldVersionWithdrawals: [],
          processing: new Map(),
          rotations: [],
          catchingUp: false,
          now: NOW,
        },
        { contacts: { rows: [], hydrated: true, failed: false }, registrations: { records: [] } },
      ).items,
      url,
      l1ChainId,
      NOW,
    )

  it("lists a burn being proven as a pending withdrawal of its amount to its raw address", () => {
    expect(listed([record({})])).toEqual([
      {
        id: "wdraw_1",
        ts: expect.any(Number),
        direction: "out",
        pending: true,
        amount: FIGURE,
        kind: "withdrawal",
        phase: "submitting",
        label: WITHDRAWAL_PHASE_COPY.submitting.pill,
        chain: { id: L1 },
        recipient: TO,
        waiting: { kind: "proving" },
      },
    ])
  })

  it.each([
    { phase: "l2_mined", pending: true },
    { phase: "awaiting_proven", pending: true },
    { phase: "finalizing_l1", pending: true },
    { phase: "swapping", pending: true },
    { phase: "bridging", pending: true },
    { phase: "recoverable", pending: true },
    { phase: "recovered", pending: false },
    { phase: "failed", pending: false },
  ] as const)("lists a sent burn at $phase with its badge and its transaction", (row) => {
    const [item] = listed([
      record({ phase: row.phase, l2TxHash: BURN, phaseEnteredAt: NOW - 60_000 }),
    ])
    expect(item).toMatchObject({
      kind: "withdrawal",
      phase: row.phase,
      pending: row.pending,
      label: WITHDRAWAL_PHASE_COPY[row.phase].pill,
      tx: { hash: BURN, url: url(BURN) },
    })
    expect(item).not.toHaveProperty("delayed")
  })

  it("names the release Ethereum paid on its explorer, and gives only its hash on a local chain", () => {
    const paid = record({ phase: "done", l2TxHash: BURN, l1TxHash: RELEASE, endTime: NOW })
    const [item] = listed([paid])
    expect(item).toMatchObject({
      phase: "done",
      pending: false,
      l1Tx: { hash: RELEASE, url: `https://sepolia.etherscan.io/tx/${RELEASE}` },
    })
    expect(item).not.toHaveProperty("label")
    const [local] = listed([paid], L1_CHAIN_ID.LOCAL)
    expect(local).toMatchObject({ chain: { id: L1_CHAIN_ID.LOCAL }, l1Tx: { hash: RELEASE } })
    expect(local).not.toHaveProperty("l1Tx.url")
  })

  it("names a bridge's destination chain, and says so once the bridge filled it", () => {
    const bridgeOut = { chainId: 8453, chainName: "Base" } as WithdrawalRecord["bridgeOut"]
    const [bridging, filled] = listed([
      record({ localId: "a", phase: "bridging", l2TxHash: BURN, bridgeOut, startTime: NOW - 1 }),
      record({
        localId: "b",
        phase: "done",
        l2TxHash: BURN,
        bridgeOut: { ...bridgeOut!, fillTxHash: RELEASE },
        endTime: NOW - 2,
      }),
    ])
    expect(bridging).toMatchObject({ id: "a", chain: { id: 8453, name: "Base" } })
    expect(bridging).not.toHaveProperty("bridgeFilled")
    expect(filled).toMatchObject({ id: "b", chain: { id: 8453, name: "Base" }, bridgeFilled: true })
  })

  const USDC = 10n ** 6n
  const SWAP = `0x${"5a".repeat(32)}` as const
  /** 12.5 DAI to USDC with its fee known: 0.25 DAI to the executor's relayer, 0.25 to the swap's. */
  const swapped = (over: Partial<WithdrawalRecord>) =>
    record({
      l2TxHash: BURN,
      relayerTip: (DAI / 4n).toString(),
      swapOutput: "USDC",
      swapRelayerTip: (DAI / 4n).toString(),
      swapEstimatedOut: (24n * USDC).toString(),
      swapOutputDecimals: 6,
      ...over,
    })

  it("shows a swap's quoted figure, its rate per DAI swapped and its swap on Etherscan", () => {
    const [item] = listed([swapped({ phase: "done", swapExecuteTxHash: SWAP, endTime: NOW })])
    expect(item).toMatchObject({
      swap: {
        coin: "USDC",
        received: { atomic: (24n * USDC).toString(), decimals: 6, as: "estimate" },
        rate: 2,
        tx: { hash: SWAP, url: `https://sepolia.etherscan.io/tx/${SWAP}` },
      },
    })
  })

  it.each([
    { name: "a bridge's floor until it fills", filledAmount: undefined, as: "minimum", out: 23n },
    { name: "what the fill paid once it fills", filledAmount: 25n, as: "paid", out: 25n },
  ] as const)("shows $name", (row) => {
    const bridgeOut = {
      chainId: 8453,
      chainName: "Base",
      minReceived: (23n * USDC).toString(),
      acrossFee: "0",
      ...(row.filledAmount && { filledAmount: (row.filledAmount * USDC).toString() }),
    } as WithdrawalRecord["bridgeOut"]
    const [item] = listed([
      swapped({ phase: "bridging", swapEstimatedOut: undefined, bridgeOut, phaseEnteredAt: NOW }),
    ])
    expect(item).toMatchObject({
      swap: { received: { atomic: (row.out * USDC).toString(), decimals: 6, as: row.as } },
    })
  })

  it.each(["failed", "recovered"] as const)(
    "names no figure or rate for a swap that %s, and keeps its swap transaction",
    (phase) => {
      const [item] = listed([swapped({ phase, swapExecuteTxHash: SWAP, endTime: NOW })])
      expect(item).toMatchObject({ swap: { coin: "USDC", tx: { hash: SWAP } } })
      expect(item).not.toHaveProperty("swap.received")
      expect(item).not.toHaveProperty("swap.rate")
    },
  )

  it("names no figure or rate for a swap until its fee is known", () => {
    const [item] = listed([
      swapped({ phase: "swapping", relayerTip: undefined, phaseEnteredAt: NOW }),
    ])
    expect(item).toMatchObject({ swap: { coin: "USDC" } })
    expect(item).not.toHaveProperty("swap.received")
    expect(item).not.toHaveProperty("swap.rate")
  })

  it("says a release that waits past the hour is delayed, and still pending", () => {
    const [item] = listed([
      record({ phase: "l2_mined", l2TxHash: BURN, phaseEnteredAt: NOW - 2 * HOUR }),
    ])
    expect(item).toMatchObject({ phase: "l2_mined", pending: true, delayed: true })
    expect(item).not.toHaveProperty("failure")
  })

  it("words a failure as the web wallet words a failed withdrawal, and a dropped link's as a link's", () => {
    const dropped = { code: "withdrawal.dropped" } as const
    const failed = { code: "tx.failed" } as const
    const items = listed([
      record({ localId: "own", phase: "failed", failure: dropped }),
      record({ localId: "link", phase: "failed", failure: dropped, source: "paylink" }),
      record({ localId: "other", phase: "failed", failure: failed }),
    ])
    const failure = (id: string) => items.find((item) => item.id === id)
    expect(failure("own")).toMatchObject({
      phase: "failed",
      failure: { ...dropped, message: withdrawalFailureText({ failure: dropped }) },
    })
    expect(failure("link")).toMatchObject({
      failure: {
        ...dropped,
        message: withdrawalFailureText({ failure: dropped, source: "paylink" }),
      },
    })
    expect(withdrawalFailureText({ failure: dropped, source: "paylink" })).not.toBe(
      withdrawalFailureText({ failure: dropped }),
    )
    expect(failure("other")).toMatchObject({
      failure: { ...failed, message: withdrawalFailureText({ failure: failed }) },
    })
  })

  it("says what an in-flight withdrawal waits on, as front-core decides it, and nothing once paid", () => {
    const bridgeOut = { chainId: 8453, chainName: "Base" } as WithdrawalRecord["bridgeOut"]
    const items = listed([
      record({ localId: "proving" }),
      record({ localId: "mined", l2TxHash: BURN }),
      record({ localId: "bridged", phase: "l2_mined", l2TxHash: BURN, bridgeOut }),
      record({
        localId: "relayer",
        phase: "finalizing_l1",
        l2TxHash: BURN,
        phaseEnteredAt: NOW - 60_000,
      }),
      record({
        localId: "late",
        phase: "finalizing_l1",
        l2TxHash: BURN,
        phaseEnteredAt: NOW - 2 * HOUR,
      }),
      record({ localId: "paid", phase: "done", l2TxHash: BURN, endTime: NOW - 1 }),
    ])
    const waits = Object.fromEntries(
      items.map((item) => [
        item.id,
        item.kind === "withdrawal" ? item.waiting : "not a withdrawal",
      ]),
    )
    expect(waits).toEqual({
      proving: { kind: "proving" },
      mined: { kind: "submitting" },
      bridged: { kind: "releasing", chainName: "Base" },
      relayer: { kind: "awaiting-relayer", selfFinalize: false },
      late: { kind: "awaiting-relayer", selfFinalize: true },
      paid: undefined,
    })
  })

  it("keeps what a burn paid for when it funded one of the wallet's own addresses", () => {
    const [item] = listed([record({ intent: "migration", l2TxHash: BURN, phase: "l2_mined" })])
    expect(item).toMatchObject({ intent: "migration" })
  })

  it("lists a group's legs as one withdrawal: its head's, with the group's phase, sum and wait", () => {
    const gas = record({
      localId: "gas",
      groupId: GROUP,
      groupLeg: "gas",
      amount: "0.5",
      phase: "done",
      l2TxHash: BURN,
      startTime: NOW - 120_000,
      endTime: NOW - 90_000,
    })
    const funds = record({
      localId: "funds",
      groupId: GROUP,
      groupLeg: "funds",
      amount: "12",
      phase: "finalizing_l1",
      l2TxHash: RELEASE,
      phaseEnteredAt: NOW - 2 * HOUR,
    })
    expect(listed([gas, funds])).toEqual([
      expect.objectContaining({
        id: GROUP,
        pending: true,
        amount: FIGURE,
        tx: { hash: BURN, url: url(BURN) },
        kind: "withdrawal",
        phase: "finalizing_l1",
        label: WITHDRAWAL_PHASE_COPY.finalizing_l1.pill,
        recipient: TO,
        delayed: true,
        waiting: { kind: "awaiting-relayer", selfFinalize: true },
      }),
    ])
    const [unsent] = listed([gas])
    expect(unsent).toMatchObject({ id: GROUP, label: WITHDRAWAL_FUNDS_UNSENT })
  })
})
