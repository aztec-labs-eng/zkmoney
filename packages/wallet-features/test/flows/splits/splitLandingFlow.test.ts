// @vitest-environment node
/**
 * A payer on a split's link: the share they pick, paying it from the balance with an account, and
 * without one the deposit address the requester hears of before the payer sees it.
 */
import type { PublicClient } from "viem"
import { WalletError } from "@obsidion/core/errors"
import {
  createPaidClaims,
  memoryBackend,
  openDatabase,
  splitShareRequestId,
  type PaidClaims,
  type RequestInlinePacket,
  type Split,
} from "@obsidion/front-core/headless"
import { encodeLinkFragment, LinkKind } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import type {
  AccountlessResolveResult,
  resolveAccountlessRequest,
} from "../../../src/flows/requests/accountlessRequest"
import { linkShare, splitSentShare } from "../../../src/flows/splits/splitLanding"
import {
  openSplitLandingFlow,
  splitSeed,
  type ShareReports,
  type SplitLandingDeps,
} from "../../../src/flows/splits/splitLandingFlow"
import { splitLandingStep } from "../../../src/flows/splits/splitLandingTransition"
import type { ShareReport } from "../../../src/flows/splits/splitReports"
import { REMIND_AFTER_MS } from "../../../src/flows/requests/requestReports"

const ROLLUP = "0xrollup"
const L2_TOKEN = `0x${"1b".repeat(32)}`
const SEED = new Uint8Array(16).fill(7)
const SPLIT_ADDRESS = `0x${"aa".repeat(20)}`
const FRESH = `0x${"bb".repeat(20)}`
const NOW = 1_800_000_000_000
const NOTE = "Dinner at Taberna"

const SPLIT: Split = {
  createdAt: NOW,
  note: NOTE,
  token: { address: L2_TOKEN, decimals: 6, symbol: "USDC" },
  requester: { tag: "honktheg00se", address: `0x${"2c".repeat(32)}` },
  mineAtomic: 31_000_000n,
  shares: [
    { payer: { name: "Bo" }, amountAtomic: 31_000_000n, state: "owed" },
    { payer: { open: true }, amountAtomic: 24_500_000n, state: "owed" },
  ],
  deposit: { address: SPLIT_ADDRESS, deployment: "0x01020304" },
  cancelled: false,
}

const quote = (
  sipaAddress: string,
  deployment: AccountlessResolveResult["deployment"] = "active",
) =>
  ({ sipaAddress, paymentUri: `ethereum:${sipaAddress}`, deployment } as AccountlessResolveResult)

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const landingPage = () =>
  ({
    config: { l1ChainId: 31337 },
    chain: {
      oxideTuple: { read: async () => ({ l2Token: L2_TOKEN }) },
      resolveTag: async () => ({ status: "resolved" }),
    },
    now: () => NOW,
    loaders: {},
    platform: {},
    paidClaims: createPaidClaims({ db: openDatabase(memoryBackend()) }),
  } as unknown as SplitLandingDeps["page"])

interface Held<T> {
  input: T
  answer(): void
  fail(e: unknown): void
}

/** A landing whose payee resolves and reports each wait until the test answers them. */
async function landing({
  signedIn = false,
  payer,
  sentShare = null,
  reports,
  split = () => SPLIT,
  claims,
}: {
  signedIn?: boolean
  payer?: string
  /** The share the payer's sends pay, `null` for none, or "unknown" while they load. */
  sentShare?: number | null | "unknown"
  reports?: ShareReports
  split?: () => Split
  /** What this device said it paid before the link opened. */
  claims?: PaidClaims
} = {}) {
  const paying: number[] = []
  const resolves: { packet: RequestInlinePacket; answer(r: AccountlessResolveResult): void }[] = []
  const sent: Held<{ report: ShareReport; address?: string; method?: number }>[] = []
  const hold = (key: "address" | "method") => (report: ShareReport, value: string | number) =>
    new Promise<void>((answer, fail) =>
      sent.push({ input: { report, [key]: value }, answer: () => answer(), fail }),
    )
  const flow = openSplitLandingFlow(
    {
      page: landingPage(),
      seed: SEED,
      rollupAddress: async () => ROLLUP,
      publicClient: () => ({} as PublicClient),
      acceptedTokens: async () => [],
      resolveRequest: ((packet: RequestInlinePacket) =>
        new Promise((answer) =>
          resolves.push({ packet, answer }),
        )) as unknown as typeof resolveAccountlessRequest,
      reports: reports ?? {
        depositAddress: hold("address") as ShareReports["depositAddress"],
        paidAnotherWay: hold("method") as ShareReports["paidAnotherWay"],
      },
      ...(claims && { claims }),
    },
    () => ({
      split: split(),
      signedIn,
      ...(payer && { payer }),
      sent: sentShare === "unknown" ? undefined : sentShare,
      payShare: (share) => paying.push(share),
    }),
  )
  flow.start(new AbortController().signal)
  // The landing reads this device's paid claims before it sends anyone on to pay.
  await settle()
  return { flow, resolves, sent, paying }
}

/** On the ways to pay share `share`. */
async function onRoute(share: number, options?: Parameters<typeof landing>[0]) {
  const opened = await landing(options)
  opened.flow.pick(share)
  opened.flow.next()
  return opened
}

describe("a split's link", () => {
  it("reads a split's seed from its fragment, and no other kind of link's", async () => {
    expect(splitSeed(encodeLinkFragment(LinkKind.Split, SEED))).toEqual(SEED)
    expect(splitSeed(encodeLinkFragment(LinkKind.Request, SEED))).toBeUndefined()
    expect(splitSeed("not-a-link")).toBeUndefined()
  })
})

describe("picking a share", () => {
  it("goes nowhere until a share is picked, and back keeps the pick", async () => {
    const { flow } = await landing()
    flow.next()
    expect(flow.state.get()).toEqual({ step: "pick" })
    flow.pick(1)
    flow.next()
    expect(flow.state.get()).toEqual({ step: "route", share: 1 })
    flow.back()
    expect(flow.state.get()).toEqual({ step: "pick", picked: 1 })
  })

  it("opens a visitor on a split that names nobody on its next open place's ways to pay, unasked, where every place asks the same", async () => {
    const nameless = (...states: ("owed" | "paid")[]): Split => ({
      ...SPLIT,
      shares: states.map((state) => ({
        payer: { open: true },
        amountAtomic: 10_000_000n,
        state,
      })),
    })
    let split = nameless("paid", "owed", "owed")
    const { flow } = await landing({ split: () => split })
    expect(splitLandingStep(flow.state.get(), split)).toEqual({ step: "route", share: 1 })
    flow.payMethod(2)
    expect(flow.state.get()).toMatchObject({ step: "method", share: 1 })
    flow.back()
    flow.back()
    expect(splitLandingStep(flow.state.get(), split)).toEqual({ step: "route", share: 1 })
    split = nameless("paid", "paid", "owed")
    expect(splitLandingStep(flow.state.get(), split)).toEqual({ step: "route", share: 2 })
    const { flow: withAccount } = await landing({ split: () => split, signedIn: true })
    withAccount.next()
    expect(splitLandingStep(withAccount.state.get(), split, { sent: null })).toEqual({
      step: "pay",
      share: 2,
    })
  })

  it("asks a visitor which amount on a split that names nobody, while its places differ, paid ones included", async () => {
    const split: Split = {
      ...SPLIT,
      shares: [10_000_000n, 20_000_000n, 30_000_000n].map((amountAtomic, i) => ({
        payer: { open: true },
        amountAtomic,
        state: i === 2 ? "owed" : "paid",
      })),
    }
    const { flow } = await landing({ split: () => split })
    expect(splitLandingStep(flow.state.get(), split)).toEqual({ step: "pick" })
    flow.pick(2)
    flow.next()
    expect(splitLandingStep(flow.state.get(), split)).toEqual({ step: "route", share: 2 })
  })

  it("sends a signed-in payer the split lists on to pay their own share, whatever they tapped or others paid", async () => {
    const owed = (tag: string, amountAtomic: bigint) =>
      ({ payer: { tag }, amountAtomic, state: "owed" } as const)
    let split: Split = {
      ...SPLIT,
      shares: [owed("cy", 31_000_000n), owed("sam", 24_500_000n), SPLIT.shares[1]!],
    }
    const { flow } = await landing({ split: () => split, signedIn: true, payer: "sam" })
    const step = () => splitLandingStep(flow.state.get(), split, { payer: "sam", sent: null })
    flow.pick(2)
    split = {
      ...split,
      shares: split.shares.map((s, i) => (i === 0 ? { ...s, state: "paid" } : s)),
    }
    flow.next()
    expect(step()).toEqual({ step: "pay", share: 1 })
  })

  it("asks a signed-in payer whose own share reads paid before they pay the open place", async () => {
    const split: Split = {
      ...SPLIT,
      shares: [
        { payer: { tag: "sam" }, amountAtomic: 31_000_000n, state: "paid" },
        SPLIT.shares[1]!,
      ],
    }
    const { flow, paying } = await landing({ split: () => split, signedIn: true, payer: "sam" })
    const step = () => splitLandingStep(flow.state.get(), split, { payer: "sam", sent: null })
    expect(step()).toEqual({ step: "pick" })
    flow.next()
    expect(paying).toEqual([1])
  })

  it("sends a signed-in payer who already sent a share of the split back to it, not on to the next place", async () => {
    const split: Split = {
      ...SPLIT,
      shares: SPLIT.shares.map((s) => ({
        ...s,
        payer: { open: true },
        amountAtomic: 10_000_000n,
        state: "owed" as const,
      })),
    }
    const paid: Split = {
      ...split,
      shares: split.shares.map((s, i) => (i === 0 ? { ...s, state: "paid" } : s)),
    }
    const send = { action: "send", status: "success", requestId: splitShareRequestId(SEED, 0) }
    const rows = (records: (typeof send)[], read: "loaded" | "loading" | "failed" = "loaded") => ({
      records,
      loaded: read === "loaded",
      failed: read === "failed",
    })
    expect(splitSentShare([rows([send]), rows([], "failed")], paid, SEED)).toBe(0)
    expect(splitSentShare([rows([{ ...send, status: "failed" }]), rows([])], paid, SEED)).toBeNull()
    expect(splitSentShare([rows([]), rows([], "loading")], paid, SEED)).toBeUndefined()
    expect(splitSentShare([rows([]), rows([], "failed")], paid, SEED)).toBeUndefined()
    const { flow, paying } = await landing({ split: () => paid, signedIn: true, sentShare: 0 })
    expect(splitLandingStep(flow.state.get(), paid, { sent: 0 })).toEqual({ step: "pay", share: 0 })
    flow.next()
    expect(paying).toEqual([])
    expect(splitLandingStep(flow.state.get(), paid, { sent: null })).toEqual({
      step: "pay",
      share: 1,
    })
  })

  it("keeps a signed-in payer on the list, paying nothing, while their sends are unknown", async () => {
    const { flow, paying } = await landing({ signedIn: true, sentShare: "unknown" })
    flow.pick(0)
    flow.next()
    expect(paying).toEqual([])
    expect(splitLandingStep(flow.state.get(), SPLIT, { sent: undefined })).toEqual({
      step: "pick",
      picked: 0,
      checking: true,
    })
  })

  it("sends a payer with an account on to pay the share they picked from their balance", async () => {
    const { flow, paying } = await landing({ signedIn: true })
    const step = () => splitLandingStep(flow.state.get(), SPLIT, { sent: null })
    expect(step()).toEqual({ step: "pick" })
    flow.pick(0)
    flow.next()
    expect(paying).toEqual([0])
    expect(step()).toEqual({ step: "pick", picked: 0 })
    expect(linkShare(SPLIT, SEED, 0)).toEqual({
      share: {
        id: splitShareRequestId(SEED, 0),
        contactTag: "honktheg00se",
        amountAtomic: "31000000",
        tokenDecimals: 6,
        splitShare: true,
        note: NOTE,
      },
      link: { requesterPin: SPLIT.requester.address },
    })
  })
})

describe("paying by crypto wallet", () => {
  it("tells the requester of a named share's fresh address before it shows", async () => {
    const { flow, resolves, sent } = await onRoute(0)
    flow.payCrypto()
    await settle()
    expect(resolves[0]!.packet).toMatchObject({
      requestId: splitShareRequestId(SEED, 0),
      requesterTag: "honktheg00se",
      amountAtomic: 31_000_000n,
      networkId: ROLLUP,
    })
    expect(resolves[0]!.packet.sipaAddress).toBeUndefined()
    resolves[0]!.answer(quote(FRESH))
    await settle()
    expect(flow.state.get()).toMatchObject({ crypto: { kind: "preparing" } })
    expect(sent.map((s) => s.input)).toEqual([
      {
        report: { seed: SEED, share: 0, requesterTag: "honktheg00se", networkId: ROLLUP },
        address: FRESH,
      },
    ])
    sent[0]!.answer()
    await settle()
    expect(flow.state.get()).toMatchObject({ crypto: { kind: "ready", result: quote(FRESH) } })
  })

  it("never shows an address the requester didn't hear of, and tries both again", async () => {
    const { flow, resolves, sent } = await onRoute(0)
    flow.payCrypto()
    await settle()
    resolves[0]!.answer(quote(FRESH))
    await settle()
    const refused = new WalletError("request.undelivered", "offline")
    sent[0]!.fail(refused)
    await settle()
    expect(flow.state.get()).toMatchObject({ crypto: { kind: "failed", error: refused } })
    flow.retryCrypto()
    await settle()
    expect(resolves).toHaveLength(2)
  })

  it("pays the open place at the split's own address, which the requester already holds", async () => {
    const { flow, resolves, sent } = await onRoute(1)
    flow.payCrypto()
    await settle()
    expect(resolves[0]!.packet).toMatchObject({
      sipaAddress: SPLIT_ADDRESS,
      sipaDeployment: "0x01020304",
    })
    resolves[0]!.answer(quote(SPLIT_ADDRESS))
    await settle()
    expect(sent).toEqual([])
    expect(flow.state.get()).toMatchObject({
      crypto: { kind: "ready", result: quote(SPLIT_ADDRESS) },
    })
  })

  it("gives the open place a fresh address when the split's is from a gone deployment", async () => {
    const { flow, resolves, sent } = await onRoute(1)
    flow.payCrypto()
    await settle()
    resolves[0]!.answer(quote(SPLIT_ADDRESS, "expired"))
    await settle()
    expect(resolves[1]!.packet.sipaAddress).toBeUndefined()
    resolves[1]!.answer(quote(FRESH))
    await settle()
    expect(sent.map((s) => s.input.address)).toEqual([FRESH])
  })

  it("shows only the latest attempt, and goes to the paid page once a paid sheet closes", async () => {
    const { flow, resolves } = await onRoute(1)
    flow.payCrypto()
    await settle()
    flow.retryCrypto()
    await settle()
    resolves[1]!.answer(quote(SPLIT_ADDRESS))
    await settle()
    resolves[0]!.answer(quote(FRESH))
    await settle()
    expect(flow.state.get()).toMatchObject({
      crypto: { kind: "ready", result: quote(SPLIT_ADDRESS) },
    })
    flow.cryptoPaid()
    flow.closeCrypto()
    expect(flow.state.get()).toEqual({ step: "paid", share: 1 })
  })

  it("closes an unpaid sheet back to the ways to pay", async () => {
    const { flow, resolves } = await onRoute(1)
    flow.payCrypto()
    await settle()
    resolves[0]!.answer(quote(SPLIT_ADDRESS))
    await settle()
    flow.closeCrypto()
    expect(flow.state.get()).toEqual({ step: "route", share: 1 })
  })
})

describe("a share nobody owes any more", () => {
  const paid = (share: number): Split => ({
    ...SPLIT,
    shares: SPLIT.shares.map((s, i) => (i === share ? { ...s, state: "paid" } : s)),
  })

  it("goes back to the shares once the split reads it paid or cancelled, and offers no payment", async () => {
    // Cy still owes, so the list still names someone and asks who the payer is.
    const listed: Split = {
      ...SPLIT,
      shares: [
        ...SPLIT.shares,
        { payer: { name: "Cy" }, amountAtomic: 31_000_000n, state: "owed" },
      ],
    }
    const paidFirst: Split = {
      ...listed,
      shares: listed.shares.map((s, i) => (i === 0 ? { ...s, state: "paid" } : s)),
    }
    for (const gone of [paidFirst, { ...listed, cancelled: true }]) {
      let split = listed
      const { flow, resolves, sent } = await onRoute(0, { split: () => split })
      split = gone
      flow.payCrypto()
      flow.payMethod(2)
      flow.sent()
      await settle()
      expect(flow.state.get()).toEqual({ step: "pick" })
      expect(resolves).toEqual([])
      expect(sent).toEqual([])
    }
  })

  it("keeps the sheet of a payer whose own payment confirmed, then shows it paid", async () => {
    let split = SPLIT
    const { flow, resolves } = await onRoute(1, { split: () => split })
    flow.payCrypto()
    await settle()
    resolves[0]!.answer(quote(SPLIT_ADDRESS))
    await settle()
    flow.cryptoPaid()
    split = paid(1)
    flow.closeCrypto()
    expect(flow.state.get()).toEqual({ step: "paid", share: 1 })
  })
})

describe("paying another way", () => {
  it("tells the requester which way the payer used, then shows the share paid", async () => {
    const { flow, sent } = await onRoute(0)
    flow.payMethod(2)
    flow.sent()
    flow.sent()
    await settle()
    expect(sent.map((s) => s.input)).toEqual([
      {
        report: { seed: SEED, share: 0, requesterTag: "honktheg00se", networkId: ROLLUP },
        method: 2,
      },
    ])
    flow.back()
    expect(flow.state.get()).toMatchObject({ step: "method", report: { kind: "sending" } })
    sent[0]!.answer()
    await settle()
    expect(flow.state.get()).toEqual({ step: "paid", share: 0, claim: { method: 2, at: NOW } })
  })

  it("opens again on the share this device said it paid, and says it again an hour later", async () => {
    const claims = createPaidClaims({ db: openDatabase(memoryBackend()) })
    const requestId = splitShareRequestId(SEED, 0)
    await claims.save({ requestId, method: 2, at: NOW - REMIND_AFTER_MS })
    const { flow, sent } = await landing({ claims })
    await settle()
    const claim = { method: 2, at: NOW - REMIND_AFTER_MS }
    expect(flow.state.get()).toEqual({ step: "paid", share: 0, claim })
    flow.remind()
    flow.remind()
    expect(flow.state.get()).toEqual({ step: "paid", share: 0, claim, remind: { kind: "sending" } })
    await settle()
    expect(sent.map((s) => s.input)).toEqual([
      {
        report: { seed: SEED, share: 0, requesterTag: "honktheg00se", networkId: ROLLUP },
        method: 2,
      },
    ])
    sent[0]!.answer()
    await settle()
    expect(flow.state.get()).toEqual({ step: "paid", share: 0, claim: { method: 2, at: NOW } })
    expect(await claims.get(requestId)).toEqual({ requestId, method: 2, at: NOW })
  })

  it("keeps a payer who signs in after saying they paid on the paid page, never on to pay it", async () => {
    const claims = createPaidClaims({ db: openDatabase(memoryBackend()) })
    await claims.save({ requestId: splitShareRequestId(SEED, 0), method: 2, at: NOW })
    const split: Split = {
      ...SPLIT,
      shares: [{ ...SPLIT.shares[0]!, payer: { tag: "sam" } }, SPLIT.shares[1]!],
    }
    const { flow, paying } = await landing({
      claims,
      split: () => split,
      signedIn: true,
      payer: "sam",
    })
    expect(splitLandingStep(flow.state.get(), split, { payer: "sam", sent: null })).toEqual({
      step: "paid",
      share: 0,
      claim: { method: 2, at: NOW },
    })
    flow.next()
    expect(paying).toEqual([])
  })

  it("leaves a claimed share the requester confirmed, and sends nothing again", async () => {
    const claims = createPaidClaims({ db: openDatabase(memoryBackend()) })
    await claims.save({ requestId: splitShareRequestId(SEED, 0), method: 2, at: 0 })
    const confirmed = {
      ...SPLIT,
      shares: SPLIT.shares.map((s, i) => (i === 0 ? { ...s, state: "paidOutside" as const } : s)),
    }
    const { flow, sent } = await landing({ claims, split: () => confirmed })
    await settle()
    expect(flow.state.get()).toEqual({ step: "route", share: 1 })
    flow.remind()
    expect(sent).toEqual([])
  })

  it("keeps the payer on the way's page when the report fails, to send it again", async () => {
    const { flow } = await onRoute(0, {
      reports: {
        depositAddress: async () => {},
        paidAnotherWay: async () => {
          throw new WalletError("contact.cannotReceive", "honktheg00se")
        },
      },
    })
    flow.payMethod(2)
    flow.sent()
    await settle()
    expect(flow.state.get()).toMatchObject({
      step: "method",
      report: { kind: "failed", error: expect.objectContaining({ code: "contact.cannotReceive" }) },
    })
  })

  it("refuses to report from a front with no throwaway messaging client", async () => {
    const opened = openSplitLandingFlow(
      {
        page: landingPage(),
        seed: SEED,
        rollupAddress: async () => ROLLUP,
        publicClient: () => ({} as PublicClient),
        resolveRequest: (async () => quote(FRESH)) as unknown as typeof resolveAccountlessRequest,
      },
      () => ({ split: SPLIT, signedIn: false, sent: null, payShare: () => {} }),
    )
    opened.start(new AbortController().signal)
    opened.pick(0)
    opened.next()
    opened.payMethod(2)
    opened.sent()
    await settle()
    expect(opened.state.get()).toMatchObject({
      report: { kind: "failed", error: expect.objectContaining({ code: "messaging.unsupported" }) },
    })
  })
})
