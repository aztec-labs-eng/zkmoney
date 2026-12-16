// @vitest-environment node
/** The request landing's flows: the checks a link passes before a payer pays, and who acts on them. */
import type { PublicClient } from "viem"
import { WalletError } from "@obsidion/core/errors"
import {
  createPaidClaims,
  encodeRequestInline,
  memoryBackend,
  openDatabase,
  type PaidClaims,
  type RegistryTagResolution,
  type RequestInlinePacket,
} from "@obsidion/front-core/headless"
import { buildPaymentRequestPaidAnotherWay } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import type {
  AccountlessResolveResult,
  resolveAccountlessRequest,
} from "../../../src/flows/requests/accountlessRequest"
import {
  landingPacket,
  openAccountlessRequestFlow,
  openSignedInRequestFlow,
  type AccountlessLandingDeps,
  type SignedInHandOff,
  type RequestReports,
} from "../../../src/flows/requests/requestLandingFlow"
import { REMIND_AFTER_MS, type RequestReport } from "../../../src/flows/requests/requestReports"
import { requesterMismatch } from "../../../src/requests/accountlessRequestErrors"

const ROLLUP = "0xrollup"
const L2_TOKEN = `0x${"1b".repeat(32)}`
const SIPA = `0x${"aa".repeat(20)}`
const NOW = 1_800_000_000_000

const packetFor = (over: Partial<RequestInlinePacket> = {}): RequestInlinePacket => ({
  requestId: `0x${"0a".repeat(32)}`,
  requesterTag: "alice",
  requesterAddress: `0x${"2c".repeat(32)}`,
  amountAtomic: 1_000_000n,
  tokenAddress: L2_TOKEN,
  tokenDecimals: 6,
  tokenSymbol: "DAI",
  networkId: ROLLUP,
  sipaAddress: SIPA,
  note: "Pizza dinner",
  ...over,
})

const quote = (paymentUri: string) =>
  ({ sipaAddress: SIPA, paymentUri } as AccountlessResolveResult)

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A page whose Registry answers `status` for every tag. */
function landingPage(status: RegistryTagResolution["status"] = "resolved") {
  const chain = {
    oxideTuple: { read: async () => ({ l2Token: L2_TOKEN }) },
    resolveTag: async () => ({ status }),
  }
  return {
    config: { l1ChainId: 31337 },
    chain,
    now: () => NOW,
    loaders: {},
    platform: {},
    paidClaims: createPaidClaims({ db: openDatabase(memoryBackend()) }),
  } as unknown as AccountlessLandingDeps["page"]
}

/** An accountless landing whose each payee resolve is held until the test answers or fails it. */
function accountless(
  packet = packetFor(),
  standing = false,
  reports?: RequestReports,
  claims?: PaidClaims,
) {
  const resolves: { answer(r: AccountlessResolveResult): void; fail(e: unknown): void }[] = []
  const resolveRequest = (() =>
    new Promise((answer, fail) =>
      resolves.push({ answer, fail }),
    )) as unknown as typeof resolveAccountlessRequest
  const flow = openAccountlessRequestFlow({
    page: landingPage(),
    packet,
    standing,
    rollupAddress: async () => ROLLUP,
    publicClient: () => ({} as PublicClient),
    acceptedTokens: async () => [],
    resolveRequest,
    ...(reports && { reports }),
    ...(claims && { claims }),
  })
  return { flow, resolves }
}

/** A signed-in landing, and every hand-off it made to the send screen. */
function signedIn({
  packet = packetFor(),
  standing = false,
  status = "resolved" as RegistryTagResolution["status"],
  rollupAddress = async () => ROLLUP,
  claims = createPaidClaims({ db: openDatabase(memoryBackend()) }) as Pick<PaidClaims, "get">,
  fromPaid = false,
} = {}) {
  const handedOff: { to: string; state?: SignedInHandOff }[] = []
  const flow = openSignedInRequestFlow(
    {
      page: landingPage(status),
      packet,
      standing,
      rollupAddress,
      claims,
      payDetailsOf: () => ({ read: async () => null }),
    },
    () => ({
      navigate: (to, { state }) => void handedOff.push({ to, ...(state && { state }) }),
      link: "/request#fragment",
      fromPaid,
    }),
  )
  return { flow, handedOff }
}

describe("the request a landing opens on", () => {
  const link = encodeRequestInline(packetFor())

  it.each([
    ["a link on its payee's own pay page", "alice"],
    ["a link on a pay page that names its payee in another form", "@Alice.zk.money"],
    ["a link outside a pay page", undefined],
  ])("reads %s as the link's request", (_, pathTag) => {
    expect(landingPacket(link, pathTag)).toMatchObject({
      requestId: packetFor().requestId,
      requesterTag: "alice",
      amountAtomic: 1_000_000n,
    })
  })

  it.each([
    ["a link on another payee's pay page", link, "bob"],
    ["a fragment that is no request", "not-a-request", undefined],
    ["a pay page whose tag no wallet can hold", "", "not a tag"],
    ["a request path with no link", "", undefined],
  ])("refuses %s", (_, fragment, pathTag) => {
    expect(landingPacket(fragment, pathTag)).toBeNull()
  })

  it("stands a bare pay page for any amount to its tag", () => {
    expect(landingPacket("", "@Alice")).toEqual({
      requestId: expect.stringMatching(/^0x00[0-9a-f]{62}$/),
      requesterTag: "alice",
      amountAtomic: 0n,
      networkId: "",
    })
  })
})

describe("an accountless payer's landing", () => {
  it.each([
    ["a packet for another rollup", { networkId: "0xother" }, "wrongNetwork"],
    ["an expired packet", { expiresAt: NOW - 1000 }, "expired"],
  ] as const)(
    "refuses %s before it resolves the payee, under a replayed start",
    async (_, over, problem) => {
      const { flow, resolves } = accountless(packetFor(over))
      const replayed = new AbortController()
      flow.start(replayed.signal)
      replayed.abort()
      flow.start(new AbortController().signal)
      await settle()
      expect(flow.state.get()).toEqual({ kind: "problem", problem })
      expect(resolves).toHaveLength(0)
    },
  )

  const FINAL = new WalletError("contact.unregistered", "alice")
  it.each([
    [
      "a tag that now names the requester's new account",
      requesterMismatch("alice", "moved"),
      { kind: "problem", problem: "requesterMoved" },
    ],
    [
      "a token whose decimals differ from the link's",
      new WalletError(
        "request.decimalsMismatch",
        "Request link declares 6 decimals; the token has 18",
      ),
      { kind: "problem", problem: "wrongToken" },
    ],
    [
      "a payee still on a retired rollup",
      new WalletError("contact.notUpgraded", undefined, { data: { tag: "alice" } }),
      { kind: "problem", problem: "notUpgraded" },
    ],
    ["a registry refusal", FINAL, { kind: "error", final: FINAL }],
    ["any other failure", new Error("rpc down"), { kind: "error" }],
  ])("shows %s as the payer's panel", async (_, error, panel) => {
    const { flow, resolves } = accountless()
    flow.start(new AbortController().signal)
    await settle()
    resolves[0].fail(error)
    await settle()
    expect(flow.state.get()).toEqual(panel)
  })

  it("resolves once across a replayed start, and only the latest retry's answer shows", async () => {
    const { flow, resolves } = accountless()
    const replayed = new AbortController()
    flow.start(replayed.signal)
    replayed.abort()
    flow.start(new AbortController().signal)
    await settle()
    expect(resolves).toHaveLength(1)
    flow.retry()
    await settle()
    resolves[0].answer(quote("ethereum:old"))
    await settle()
    expect(flow.state.get()).toEqual({ kind: "loading" })
    resolves[1].answer(quote("ethereum:new"))
    await settle()
    expect(flow.state.get()).toEqual({ kind: "resolved", result: quote("ethereum:new") })
    flow.retry()
    expect(flow.state.get()).toEqual({ kind: "resolved", result: quote("ethereum:new") })
  })

  it("resolves a bare pay page without a link's checks", async () => {
    const { flow, resolves } = accountless(packetFor({ networkId: "" }), true)
    flow.start(new AbortController().signal)
    await settle()
    resolves[0].answer(quote("ethereum:standing"))
    await settle()
    expect(flow.state.get()).toEqual({ kind: "resolved", result: quote("ethereum:standing") })
  })

  it("leaves the panel alone once the screen has gone", async () => {
    const { flow, resolves } = accountless()
    const shown = new AbortController()
    flow.start(shown.signal)
    await settle()
    shown.abort()
    resolves[0].answer(quote("ethereum:late"))
    await settle()
    expect(flow.state.get()).toEqual({ kind: "loading" })
  })
})

describe("an accountless payer who paid another way", () => {
  it("tells the requester the link's request and the way, then shows it paid", async () => {
    const reported: { report: RequestReport; method: number; answer(): void }[] = []
    const { flow } = accountless(packetFor(), false, {
      paidAnotherWay: (report, method) =>
        new Promise((answer) => reported.push({ report, method, answer: () => answer() })),
    })
    flow.start(new AbortController().signal)
    flow.payMethod(2)
    flow.sent()
    flow.sent()
    expect(reported.map(({ report, method }) => ({ report, method }))).toEqual([
      {
        report: { requestId: packetFor().requestId, requesterTag: "alice", networkId: ROLLUP },
        method: 2,
      },
    ])
    flow.back()
    expect(flow.way.get()).toMatchObject({ step: "method", report: { kind: "sending" } })
    reported[0]!.answer()
    await settle()
    expect(flow.way.get()).toEqual({ step: "sent", claim: { method: 2, at: NOW } })
  })

  it("reports a Receive code's payment on the page's own network, since the code names none", async () => {
    const { flow } = accountless(packetFor({ networkId: "", compact: true }), false, {
      paidAnotherWay: async ({ requestId, networkId }, method) =>
        void buildPaymentRequestPaidAnotherWay({ requestId, networkId, method }),
    })
    flow.start(new AbortController().signal)
    flow.payMethod(2)
    flow.sent()
    await settle()
    expect(flow.way.get()).toEqual({ step: "sent", claim: { method: 2, at: NOW } })
  })

  it("keeps the payer on the way's page when the report fails, to send it again", async () => {
    let refuse = true
    const { flow } = accountless(packetFor(), false, {
      paidAnotherWay: async () => {
        if (refuse) throw new WalletError("contact.cannotReceive", "alice")
      },
    })
    flow.start(new AbortController().signal)
    flow.payMethod(2)
    flow.sent()
    await settle()
    expect(flow.way.get()).toMatchObject({
      step: "method",
      method: 2,
      report: { kind: "failed", error: expect.objectContaining({ code: "contact.cannotReceive" }) },
    })
    refuse = false
    flow.sent()
    await settle()
    expect(flow.way.get()).toEqual({ step: "sent", claim: { method: 2, at: NOW } })
  })
})

describe("an accountless payer who said they paid", () => {
  it("opens on the paid page again, and says it again an hour later", async () => {
    const claims = createPaidClaims({ db: openDatabase(memoryBackend()) })
    const { requestId } = packetFor()
    const at = NOW - REMIND_AFTER_MS
    await claims.save({ requestId, method: 2, at })
    const reported: { method: number; answer(): void }[] = []
    const { flow } = accountless(
      packetFor(),
      false,
      {
        paidAnotherWay: (_report, method) =>
          new Promise((answer) => reported.push({ method, answer: () => answer() })),
      },
      claims,
    )
    flow.start(new AbortController().signal)
    await settle()
    expect(flow.way.get()).toEqual({ step: "sent", claim: { method: 2, at } })
    flow.remind()
    flow.remind()
    await settle()
    expect(reported.map((r) => r.method)).toEqual([2])
    reported[0]!.answer()
    await settle()
    expect(flow.way.get()).toEqual({ step: "sent", claim: { method: 2, at: NOW } })
    expect(await claims.get(requestId)).toEqual({ requestId, method: 2, at: NOW })
  })
})

describe("a signed-in payer's landing", () => {
  it("opens the pay sheet on its paid page for a payment this device said it made another way", async () => {
    const claims = createPaidClaims({ db: openDatabase(memoryBackend()) })
    await claims.save({ requestId: packetFor().requestId, method: 2, at: NOW })
    const { flow, handedOff } = signedIn({ claims })
    flow.start(new AbortController().signal)
    await settle()
    expect(handedOff).toMatchObject([
      { to: "/", state: { openLinkShare: { claim: { method: 2, at: NOW } } } },
    ])
  })

  it("opens Home bare right after signing in from the paid page", async () => {
    const claims = createPaidClaims({ db: openDatabase(memoryBackend()) })
    await claims.save({ requestId: packetFor().requestId, method: 2, at: NOW })
    const { flow, handedOff } = signedIn({ claims, fromPaid: true })
    flow.start(new AbortController().signal)
    await settle()
    expect(handedOff).toEqual([{ to: "/" }])
  })

  it("hands an unpaid request to its pay sheet even from the paid page's query", async () => {
    const { flow, handedOff } = signedIn({ fromPaid: true })
    flow.start(new AbortController().signal)
    await settle()
    expect(handedOff[0]?.state).toHaveProperty("openLinkShare")
  })

  it("hands a set amount that passes its checks to its pay sheet over Home", async () => {
    const { flow, handedOff } = signedIn()
    flow.start(new AbortController().signal)
    await settle()
    expect(handedOff).toEqual([
      {
        to: "/",
        state: {
          openLinkShare: {
            share: {
              id: packetFor().requestId,
              contactTag: "alice",
              amountAtomic: "1000000",
              tokenDecimals: 6,
              note: packetFor().note,
            },
            link: { requesterPin: packetFor().requesterAddress },
          },
        },
      },
    ])
    expect(flow.state.get()).toEqual({ kind: "checking" })
  })

  it("hands any amount that passes its checks to the send screen", async () => {
    const { flow, handedOff } = signedIn({ packet: packetFor({ amountAtomic: 0n }) })
    flow.start(new AbortController().signal)
    await settle()
    expect(handedOff).toEqual([
      {
        to: "/contacts/alice/send",
        state: {
          request: {
            id: packetFor().requestId,
            tag: "alice",
            amount: "",
            source: "link",
            requesterPin: packetFor().requesterAddress,
            note: packetFor().note,
            link: "/request#fragment",
            standing: false,
          },
        },
      },
    ])
  })

  it.each([
    ["a packet for another rollup", {}, { networkId: "0xother" }, "wrongNetwork"],
    [
      "a standing page for a tag nobody holds",
      { standing: true, status: "notFound" },
      {},
      "unknownPayee",
    ],
    [
      "a standing page for a tag on a retired rollup",
      { standing: true, status: "staleRollup" },
      {},
      "notUpgraded",
    ],
  ] as const)("shows %s and hands off nothing", async (_, opts, over, problem) => {
    const { flow, handedOff } = signedIn({ ...opts, packet: packetFor(over) })
    flow.start(new AbortController().signal)
    await settle()
    expect(flow.state.get()).toEqual({ kind: "problem", problem })
    expect(handedOff).toEqual([])
  })

  it("fails without a hand-off when the tab's rollup can't be verified", async () => {
    const { flow, handedOff } = signedIn({
      rollupAddress: () => Promise.reject(new Error("L1 unavailable")),
    })
    flow.start(new AbortController().signal)
    await settle()
    expect(flow.state.get()).toEqual({ kind: "failed" })
    expect(handedOff).toEqual([])
  })

  it("hands off nothing once the screen has gone", async () => {
    const { flow, handedOff } = signedIn()
    const shown = new AbortController()
    flow.start(shown.signal)
    shown.abort()
    await settle()
    expect(handedOff).toEqual([])
  })
})
