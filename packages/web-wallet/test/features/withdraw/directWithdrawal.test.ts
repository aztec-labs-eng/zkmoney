// @vitest-environment node
/** A withdrawal of DAI to Ethereum, from its review to its record: one transaction, or none. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { selectFeed, selectNotifications, userFlowActive } from "@obsidion/front-core"
import { stablecoinPayoutDecimals, type WithdrawalSettlement } from "@obsidion/sdk"
import { donationWithdraw } from "@obsidion/wallet-features/flows/donate/donateFlow"
import type {
  WithdrawPlan,
  WithdrawRoute,
} from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import { DEMO_WITHDRAWAL_FEE } from "../../../src/dev/fakeL1Rpc"
import { assignReads } from "../../support/fakeReads"
import { closeTestSession } from "../../support/page"
import { LIMIT } from "../../support/publicLimit"
import { watchWalletDb } from "../../support/submitBoundary"
import {
  ALLOWANCE,
  EXECUTOR,
  MESSAGE_FEE,
  NETWORK_MAX,
  NOTHING,
  OPEN_POLICY,
  PER_CALL_POLICY,
  PUBLISHED,
  expectAsReviewed,
  messagesFor,
  openVerifiedPage,
  planOf,
  submitOnSheet,
  txHash,
  wallet,
} from "../../support/verifiedWithdrawal"

beforeEach(openVerifiedPage)
afterEach(closeTestSession)

const throws = (error: unknown) => () => {
  throw error
}
/** A burn that never goes out, a prompt the user closed, a signature that fails, a lost answer. */
const UNPROVEN = new Error("no proof")
const DISMISSED = new DOMException("dismissed", "NotAllowedError")
const UNSIGNED = new Error("client data too long")
const UNANSWERED = new Error("fetch failed")

/** An amount one message cannot carry. */
const SEVERAL = 3n * NETWORK_MAX
const PLAN = planOf(SEVERAL)

describe("a direct withdrawal", () => {
  it.each([
    ["in one message", planOf(PUBLISHED)],
    ["in several", PLAN],
    ["in several, to a fresh address", planOf(SEVERAL, { fresh: true })],
  ])("is one prompt, one transaction, one record and one Operation: %s", async (_case, plan) => {
    const { send, asked, withdrawals, operations } = wallet()
    const { localId } = await send(plan)
    expect(asked).toEqual(["prompt", "burn"])
    expect(operations()).toHaveLength(1)
    const count = messagesFor(plan.burnAtomic)
    const stored = await withdrawals()
    expect(stored).toMatchObject([
      {
        localId,
        phase: "l2_mined",
        operation: "settled",
        l2TxHash: txHash(1),
        recipient: plan.recipient,
        rawAmount: `${plan.burnAtomic}`,
        tokenSymbol: "DAI",
        deployment: { executor: EXECUTOR },
        withdrawalFee: `${BigInt(count) * DEMO_WITHDRAWAL_FEE}`,
        relayerTip: `${BigInt(count) * WITHDRAW_RELAYER_TIP}`,
        proverTip: `${plan.proverTip}`,
        messages: Array(count).fill({ released: false }),
      },
    ])
    expect(new Set(stored[0]!.messages!.map((m) => m.withdrawalId)).size).toBe(count)
  })

  it("sends its larger message first with the one tip, and keeps each under its own names", async () => {
    const names = (byte: string) => ({
      withdrawalId: `0x${`${byte}1`.repeat(32)}` as const,
      messageHash: `0x${`${byte}2`.repeat(32)}` as const,
      finalizationRequest: `0x${`${byte}3`.repeat(32)}` as const,
    })
    const [first, second] = [names("a"), names("b")]
    const { send, withdrawals, outcome } = wallet({ identities: [first, second] })
    const plan = planOf(2n * NETWORK_MAX - 1n)
    const { recipient, proverTip } = plan
    expect(proverTip).toBeGreaterThan(0n)
    await send(plan)
    expect((await outcome()).messages).toEqual([
      { recipient, debit: NETWORK_MAX, proverTip },
      { recipient, debit: NETWORK_MAX - 1n, proverTip: 0n },
    ])
    const [stored, ...more] = await withdrawals()
    expect(more).toEqual([])
    expect(stored).toMatchObject({ phase: "l2_mined", l2TxHash: txHash(1) })
    expect(stored!.messages).toEqual([
      { amount: `${NETWORK_MAX}`, ...first, released: false },
      { amount: `${NETWORK_MAX - 1n}`, ...second, released: false },
    ])
  })

  it("is one row of the activity and of the bell, however many messages it takes", async () => {
    const { session, send } = wallet()
    const stops = [session.feed.subscribe(() => {}), session.bell.subscribe(() => {})]
    const { localId } = await send(PLAN)
    const contacts = { rows: [], hydrated: true, failed: false }
    const { items } = selectFeed(session.feed.get(), { contacts, registrations: { records: [] } })
    expect(items).toMatchObject([{ kind: "withdrawal", record: { localId } }])
    const { sources, state, events, now } = session.bell.get()
    const entries = selectNotifications(sources, state, events, now)
    expect(entries).toMatchObject([{ about: { item: { record: { localId } } } }])
    stops.forEach((stop) => stop())
  })

  it("keeps the name its recipient was picked by, and a donation link's address as the link's", async () => {
    const { session, send } = wallet()
    const link = { recipient: PLAN.recipient, title: "SEAL · Verified by zk.money" }
    const { chosen } = donationWithdraw(link, PUBLISHED, DEFAULT_DECIMALS, PLAN.chainId)
    const stored = async (over: Partial<WithdrawPlan>) =>
      session.withdrawals.get((await send(planOf(PUBLISHED, over))).localId)
    const named = await stored({ name: "Rainbow" })
    const linked = await stored({ ...chosen })
    expect(named?.recipientAlias).toBe("Rainbow")
    expect(linked?.recipientAlias).toBeUndefined()
    expect(linked?.recipientProvenance).toBe("donation-link")
  })
})

describe("the recipient of a direct withdrawal", () => {
  const DOWN = new Error("screening down")
  const blocks = async (address: string) => ({ compliant: address !== PLAN.recipient })
  it.each([
    ["blocked", blocks, false, { code: "withdraw.addressBlocked" }],
    ["blocked, a fresh address", blocks, true, { code: "withdraw.addressBlocked" }],
    ["unread", throws(DOWN), false, DOWN],
    ["unread, a fresh address", throws(DOWN), true, DOWN],
  ])("stops it before the prompt when its screening is %s", async (_case, screen, fresh, error) => {
    const { send, asked, operations, outcome } = wallet({ screen })
    await expect(send(planOf(PUBLISHED, { fresh }))).rejects.toMatchObject(error)
    expect(asked).toEqual([])
    expect(await outcome()).toEqual(NOTHING)
    expect(operations()).toEqual([])
  })
})

describe("a direct withdrawal that changed since its review", () => {
  const other = EthAddress.fromString(`0x${"e6".repeat(20)}`)
  const executorOf =
    (over: (fee: bigint) => Partial<WithdrawalSettlement["executor"]>, relayerTip = 0n) =>
    (s: WithdrawalSettlement): WithdrawalSettlement => ({
      ...s,
      executor: { ...s.executor, ...over(s.executor.fee) },
      relayerTip: s.relayerTip + relayerTip,
    })
  const released = (s: WithdrawalSettlement): WithdrawalSettlement => ({
    ...s,
    finalizationRequest: { ...s.finalizationRequest, portal: other },
  })

  it.each([
    ["it now takes more messages", undefined, "deposit.feeChanged", NETWORK_MAX - 1n],
    ["another executor takes it", executorOf(() => ({ address: other })), "deposit.feeChanged"],
    ["another portal releases it", released, "deposit.feeChanged"],
    ["its fee rose", executorOf((fee) => ({ fee: fee + 1n })), "deposit.feeChanged"],
    ["its relayer costs more", executorOf(() => ({}), 1n), "deposit.feeChanged"],
    [
      "the same fee is shared out another way",
      executorOf((fee) => ({ fee: fee + 1n }), -1n),
      "deposit.feeChanged",
    ],
    [
      "no message can hold its tip",
      executorOf(() => ({ fee: NETWORK_MAX - PLAN.proverTip - WITHDRAW_RELAYER_TIP })),
      "withdraw.bridgeBelowFloor",
    ],
  ] as const)(
    "is refused before the prompt when %s",
    async (_case, settles, code, cap?: bigint) => {
      const { session, send, asked, outcome } = wallet({ settles })
      if (cap !== undefined) assignReads(session.page.chain, { currentTxAmountCap: () => cap })
      await expect(send(PLAN)).rejects.toMatchObject({ code })
      expect(asked).toEqual([])
      expect(await outcome()).toEqual(NOTHING)
    },
  )

  it("is checked and sent on one read of its sponsor", async () => {
    const { send, outcome } = wallet({ policies: [OPEN_POLICY, PER_CALL_POLICY] })
    await send(PLAN)
    expectAsReviewed(await outcome(), PLAN)
  })
})

describe("the sponsored allowance of a direct withdrawal", () => {
  const USED_UP = { ...ALLOWANCE, uses: 0, refillPeriod: 0 }

  it.each([
    ["has one use left", () => ({ ...ALLOWANCE, uses: 1 })],
    ["may have renewed since its last use", () => ({ ...ALLOWANCE, uses: 0 })],
    ["cannot be read", throws(new Error("node down"))],
  ])("carries all its messages when it %s", async (_case, allowance) => {
    const { send, outcome } = wallet({ allowance })
    await send(PLAN)
    expectAsReviewed(await outcome(), PLAN)
  })

  it("refuses it before the prompt when it is used up and never renews", async () => {
    const { send, asked, outcome } = wallet({ allowance: () => USED_UP })
    await expect(send(PLAN)).rejects.toMatchObject({ code: "sponsorship.allowanceExhausted" })
    expect(asked).toEqual([])
    expect(await outcome()).toEqual(NOTHING)
  })

  describe("when its read never answers", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }))
    afterEach(() => vi.useRealTimers())
    /** Longer than a send waits on a read it can go without. */
    const A_WHILE = 60_000
    const never = () => new Promise<never>(() => {})

    it("holds the withdrawal for a while, then lets it go out once", async () => {
      const sheet = submitOnSheet(PLAN, () => ({ allowance: never }))
      await vi.advanceTimersByTimeAsync(A_WHILE)
      const { asked, outcome } = await sheet
      expect(asked).toEqual(["prompt", "burn"])
      expectAsReviewed(await outcome(), PLAN)
    })

    it("sends nothing once the sheet is closed, and frees the wallet for the next send", async () => {
      const sheet = submitOnSheet(PLAN, (close) => ({
        allowance: () => {
          close()
          return never()
        },
      }))
      await vi.advanceTimersByTimeAsync(A_WHILE)
      const { session, asked, outcome } = await sheet
      expect(asked).toEqual([])
      expect(await outcome()).toEqual(NOTHING)
      expect(userFlowActive(session.page.prover.state.get())).toBe(false)
    })
  })
})

describe("a direct withdrawal that does not go through", () => {
  it.each([
    ["the user closes the prompt", { onPrompt: throws(DISMISSED) }, DISMISSED],
    ["the signature is rejected", { onSigned: throws(UNSIGNED) }, UNSIGNED],
  ])("leaves nothing behind when %s", async (_case, given, error) => {
    const { send, asked, outcome } = wallet(given)
    await expect(send(PLAN)).rejects.toBe(error)
    expect(asked).toEqual(["prompt"])
    expect(await outcome()).toEqual(NOTHING)
  })

  const refuseHash = () => watchWalletDb().refuse("withdrawals", txHash(1))
  it.each([
    ["its proof fails", { onProof: throws(UNPROVEN) }],
    ["its hash cannot be saved", { onProof: refuseHash }],
  ])("is one failed withdrawal, and none pending, when %s once it is signed", async (_, given) => {
    const { session, send, withdrawals, outcome } = wallet(given)
    await expect(send(PLAN)).rejects.toThrow()
    expect(await withdrawals()).toMatchObject([
      { phase: "failed", rawAmount: `${SEVERAL}`, operation: "failed" },
    ])
    expect((await outcome()).messages).toEqual([])
    expect(session.operations.live.get().size).toBe(0)
  })

  it("stays pending, each message named, when the node took it and its answer was lost", async () => {
    const { session, send, withdrawals } = wallet({ onSent: throws(UNANSWERED) })
    await send(PLAN)
    const stored = await withdrawals()
    expect(stored).toMatchObject([{ phase: "submitting", l2TxHash: txHash(1), operation: "sent" }])
    expect(stored[0]!.failure).toBeUndefined()
    expect(stored[0]!.messages!.every((m) => m.withdrawalId)).toBe(true)
    expect(session.operations.live.get().size).toBe(0)
  })
})

describe("the sheet of a direct withdrawal", () => {
  it.each([
    ["it is left alone", undefined],
    ["the user closes it as the prompt is answered", "onSigned"],
    ["the user closes it as the burn is proven", "onProof"],
    ["the user closes it once the burn is sent", "onSent"],
  ])("closes once the withdrawal is signed, and the burn runs on, when %s", async (_, moment) => {
    const sheet = await submitOnSheet(PLAN, (close) => (moment ? { [moment]: close } : {}))
    expect(sheet.closes).toEqual([["prompt"]])
    expect(sheet.asked).toEqual(["prompt", "burn"])
    expectAsReviewed(await sheet.outcome(), PLAN)
    expect(sheet.operations()).toMatchObject([{ state: "settled" }])
  })

  it.each([
    ["to show why the signature was rejected", { onSigned: throws(UNSIGNED) }, "unknown"],
    ["at the review of a prompt the user closed", { onPrompt: throws(DISMISSED) }, undefined],
  ])("stays %s, with nothing sent", async (_case, given, failure) => {
    const sheet = await submitOnSheet(PLAN, () => given)
    expect(sheet.closes).toEqual([])
    expect(sheet.state.failure).toBe(failure)
    expect(await sheet.outcome()).toEqual(NOTHING)
  })

  it.each([
    ["while it is built", "onSponsor", []],
    ["as its prompt is prepared", "onBeforePrompt", []],
    ["at its prompt", "onPrompt", ["prompt"]],
  ])("sends nothing once the user closes it %s", async (_case, moment, asked) => {
    const sheet = await submitOnSheet(PLAN, (close) => ({ [moment]: close }))
    expect(sheet.closes).toEqual([asked])
    expect(sheet.asked).toEqual(asked)
    expect(await sheet.outcome()).toEqual(NOTHING)
  })
})

describe("a withdrawal that pays through a leg", () => {
  const swap = (decimals: number): WithdrawRoute => ({
    kind: "swap",
    quote: {
      relayerTip: 0n,
      amountOut: BigInt(LIMIT) * 10n ** BigInt(decimals),
      decimals,
      floorAtomic: MESSAGE_FEE,
    },
  })
  const USDC = swap(stablecoinPayoutDecimals("USDC"))
  const GAS = 10n ** BigInt(DEFAULT_DECIMALS)
  const BRIDGE = {
    kind: "bridge",
    choice: {
      chain: { chainId: 8453, name: "Base", etaMinutes: 3 },
      token: "USDC",
      quote: {
        acrossFee: 0n,
        minReceived: 10n ** 6n,
        tip: { relayerTip: 0n },
        withdrawalFee: DEMO_WITHDRAWAL_FEE,
        proverTip: 0n,
      },
    },
  } as unknown as WithdrawRoute

  it.each([
    ["USDC", { coin: "USDC", route: USDC }],
    ["ETH", { coin: "ETH", route: swap(DEFAULT_DECIMALS) }],
    ["USDC to a fresh address", { coin: "USDC", route: USDC, fresh: true }],
    ["DAI with a gas share", { gasAtomic: GAS, route: swap(DEFAULT_DECIMALS), fresh: true }],
    ["USDC on another chain", { chainId: 8453, coin: "USDC", route: BRIDGE }],
  ] as const)(
    "is one message of its own exit, and refused where a direct one would split: %s",
    async (_case, over) => {
      const plan = planOf(PUBLISHED, over, 0n)
      const { session, send, asked, outcome } = wallet()
      await send(plan)
      const sent = await outcome()
      expect(sent.messages).toMatchObject([{ debit: PUBLISHED }])
      expect(sent.stored).toMatchObject([{ gross: PUBLISHED, mined: true }])

      assignReads(session.page.chain, { currentTxAmountCap: () => PUBLISHED - 1n })
      await expect(send(plan)).rejects.toMatchObject({ code: "withdraw.overNetworkMax" })
      expect(asked).toEqual(["prompt", "burn"])
    },
  )

  const LEG = planOf(PUBLISHED, { coin: "USDC", route: USDC }, 0n)

  it("keeps its sheet open until its prompt is answered", async () => {
    const sheet = await submitOnSheet(LEG)
    expect(sheet.closes).toEqual([["prompt"]])
    expect((await sheet.outcome()).stored).toMatchObject([{ gross: PUBLISHED, mined: true }])
  })

  it("sends nothing once the user closes its sheet at the prompt", async () => {
    const sheet = await submitOnSheet(LEG, (close) => ({ onPrompt: close }))
    expect(sheet.closes).toEqual([["prompt"]])
    expect(sheet.asked).toEqual(["prompt"])
    expect(await sheet.outcome()).toEqual(NOTHING)
  })
})
