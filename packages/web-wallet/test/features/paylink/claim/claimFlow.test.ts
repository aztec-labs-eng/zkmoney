// @vitest-environment node
// The link codec's byte checks need one realm, which jsdom splits.
/**
 * Home's claim sheet for one stashed link: the review's split, and the flow over the session's
 * records with the link's reads and the claim standing in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { closeTestSession } from "../../../support/page"
import {
  createClock,
  linkStatuses,
  loadRecords,
  peekClaimStash,
  type RegistrationTerms,
  stashClaimLink,
  TxInFlightError,
  WalletError,
  withdrawalRecord,
} from "@obsidion/front-core"
import {
  CLAIM_IO,
  DETECT_BUDGET_MS,
  openClaimFlow,
  reviewQuote,
  type ClaimInputs,
} from "@obsidion/wallet-features/flows/paylink/claimFlow"
import { tabStash } from "../../../../src/platform/storage/tabStash"
import { linkIdentity } from "@obsidion/wallet-features/flows/paylink/linkIdentity"
import type { LinkStatus } from "@obsidion/wallet-features/flows/paylink/linkStatus"
import type { PaymentLink } from "@obsidion/wallet-features/paylink/types"
import { onReported } from "../../../support/errors"
import type { ErrorModalPayload } from "../../../../src/errors/errorModal"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"
import { openTestSession } from "../../../support/session"
import {
  L2_ADDRESS,
  SIPA,
  pendingRecord,
  seedRegistration,
} from "../../../support/registrationFixtures"
import { PAYLINK_FRAGMENT } from "../../../../../wallet-features/test/fixtures/scanPayloads"

const fresh = (over: Partial<PaymentLink> = {}): PaymentLink => ({
  url: "u",
  fragment: PAYLINK_FRAGMENT,
  status: "unclaimed",
  flavor: "direct",
  amount: "20",
  claimableFrom: 100,
  ...over,
})

describe("a signup review's split", () => {
  const schedule = { fee: 1_000n, min: 0n }
  const terms: RegistrationTerms = { deadline: 1, proverTip: "40", withdrawalFee: "70" }
  const quote = (over: Partial<Parameters<typeof reviewQuote>[0]>) =>
    reviewQuote({ quoting: false, live: {}, terms, schedule, paylink: 10_000n, ...over })

  it("prices every row off the committed terms when it mounts after the claim was sent", () => {
    expect(quote({})).toMatchObject({ provingFee: 40n, paylink: 10_000n })
    expect(quote({})).toEqual(quote({ live: { tip: 1n, fee: 2n } }))
  })

  it("quotes live before the claim", () => {
    const live = quote({ quoting: true, live: { tip: 5n, fee: 9n } })
    expect(live?.provingFee).toBe(5n)
    expect(live?.networkFee).not.toBe(quote({})?.networkFee)
    expect(quote({ quoting: true, live: { tip: 5n } })).toBeUndefined()
  })

  it.each([
    ["free on the signed waiver", true, true],
    ["at its price without one", false, false],
  ])(
    "prices the tag on a deposit the link pays %s, whatever the sweep fee",
    (_, feeWaived, waived) => {
      const paid = { ...terms, paylinkDeposit: true, feeWaived }
      expect(quote({ terms: paid, sweepFee: 100n })?.tagWaived).toBe(waived)
    },
  )

  it("prices an older build's terms, which carry no fee, off the live fee", () => {
    const older = { deadline: 1, proverTip: "40" }
    expect(quote({ terms: older })).toBeUndefined()
    expect(quote({ terms: older, live: { fee: 70n } })).toEqual(quote({}))
  })
})

const tab = new Map<string, string>()
vi.stubGlobal("location", { origin: "https://wallet.test" })
vi.stubGlobal("sessionStorage", {
  getItem: (key: string) => tab.get(key) ?? null,
  setItem: (key: string, value: string) => void tab.set(key, value),
  removeItem: (key: string) => void tab.delete(key),
})

/** This tab read the link before: its seed's status stands only until a read here answers. */
const readEarlier = () =>
  tab.set(`obsidion.link-read:${linkIdentity(PAYLINK_FRAGMENT)}`, JSON.stringify(fresh()))

const ticket = (over: Partial<RegistrationTerms> = {}): RegistrationTerms => ({
  deadline: Math.floor(Date.now() / 1000) + 3_600,
  fee: "1",
  minDeposit: "0",
  paylinkFunded: true,
  paylinkId: linkIdentity(PAYLINK_FRAGMENT),
  ...over,
})

const ends: AbortController[] = []
/** The session the sheets open in, whose **Page** clocks run on the timers current when it opens. */
const openSession = () => {
  const account = { getAddress: () => ({ toString: () => L2_ADDRESS }) }
  const wallet = { networkId: "0xroll", node: {} }
  openTestSession({ wallet, account, contractService: {}, token: {}, teeSigner: {} })
}
beforeEach(() => {
  tab.clear()
  vi.spyOn(console, "error").mockImplementation(() => {})
  openSession()
})
afterEach(() => {
  for (const end of ends.splice(0)) end.abort()
  closeTestSession()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** The claim's burn to the signup's address, in `phase`. */
const burn = (phase: "submitting" | "done" | "failed") => {
  const seed = withdrawalRecord({
    networkId: "0xnet",
    localId: `w-${phase}`,
    recipient: SIPA,
    recipientProvenance: "saved-recipient",
    amount: "5",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    phase,
    startTime: 1,
  })
  return openTestSession().withdrawals.create(seed)
}

const noTick = () => {}

/** Lets what a settled read starts run, on whichever timers the test runs. */
const flush = () =>
  vi.isFakeTimers()
    ? vi.advanceTimersByTimeAsync(0)
    : new Promise<void>((resolve) => setTimeout(resolve, 0))

/** The flow over the test session, with the reads and the claim held by the test. */
async function sheet(over: Partial<ClaimInputs> = {}, registration?: RegistrationTerms) {
  stashClaimLink(tabStash, PAYLINK_FRAGMENT)
  if (registration) await seedRegistration(pendingRecord({ terms: registration }))
  await openTestSession().withdrawals.ready
  await loadRecords(openTestSession().registrations.view)
  /** Each read of the link the session's `linkStatus` started, held by the test. */
  const pending: { resolve: (s: LinkStatus) => void; reject: (e: unknown) => void }[] = []
  const reads = {
    /** The last read finds `link`; `missed`: without its note, so the reads go on. */
    answer: async (link: PaymentLink, missed = false) => {
      pending.at(-1)!.resolve({ link, missed })
      await flush()
    },
    /** The last read fails with `error`. */
    fail: async (error: unknown) => {
      pending.at(-1)!.reject(error)
      await flush()
    },
    tick: noTick as (seconds: number) => void,
    started: () => pending.length,
  }
  const session = openTestSession()
  Object.defineProperty(session, "linkStatus", {
    configurable: true,
    value: linkStatuses(
      session.page.query,
      {},
      (): Promise<LinkStatus> =>
        new Promise((resolve, reject) => void pending.push({ resolve, reject })),
    ),
  })
  const claim: { end: (e?: unknown) => void; calls: number } = { end: () => {}, calls: 0 }
  const released: string[] = []
  const inputs: ClaimInputs = {
    requested: false,
    onDone: vi.fn(),
    claimDeps: {} as never,
    chainNow: 1_000,
    detecting: false,
    funding: null,
    ...over,
  }
  const flow = openClaimFlow(session, PAYLINK_FRAGMENT, () => inputs, {
    ...CLAIM_IO,
    claim: () =>
      new Promise<string>((resolve, reject) => {
        claim.calls++
        claim.end = (e) => (e === undefined ? resolve("0xclaim") : reject(e))
      }),
    opened: () => {},
    chainSeconds: (_node, notify) => {
      reads.tick = notify
      return () => {}
    },
    release: (_session, record) => void released.push(record.sipaAddress),
  })
  const ended = new AbortController()
  ends.push(ended)
  flow.start(ended.signal)
  const claims = () => openTestSession().claims.state.get()
  return { flow, reads, claim, released, inputs, claims, end: () => ended.abort() }
}

describe("Home's claim sheet", () => {
  it("offers the claim once a read here answers, then hands off as the claim succeeds", async () => {
    const h = await sheet()
    expect(h.flow.claim(false, Promise.resolve())).toBe(false)
    await h.reads.answer(fresh())
    expect(h.flow.claim(false, Promise.resolve())).toBe(true)
    h.claim.end()
    await vi.waitFor(() => expect(h.inputs.onDone).toHaveBeenCalledOnce())
    expect(h.claims().running.size).toBe(0)
    expect(h.claim.calls).toBe(1)
  })

  it("offers nothing off this tab's earlier read alone, nor once the reads missed the note", async () => {
    vi.useFakeTimers()
    readEarlier()
    const h = await sheet()
    expect(h.flow.state.get().seedOnly).toBe(true)
    expect(h.flow.claim(false, Promise.resolve())).toBe(false)
    // The first read and the 12 more the budget allows all miss the note.
    for (let read = 0; read < 13; read++) {
      await h.reads.answer(fresh(), true)
      await vi.advanceTimersByTimeAsync(5_000)
    }
    expect(h.flow.state.get()).toMatchObject({ readSettled: true, noteMissed: true })
    expect(h.flow.claim(false, Promise.resolve())).toBe(false)
    h.flow.retryRead()
    expect(h.reads.started()).toBe(14)
    await h.reads.answer(fresh())
    expect(h.flow.claim(false, Promise.resolve())).toBe(true)
  })

  it("settles a read that never answers as missed, but not while a claim of the link runs", async () => {
    vi.useFakeTimers()
    closeTestSession()
    openSession()
    const h = await sheet()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(h.flow.state.get().readSettled).toBe(false)
    openTestSession().claims.start(PAYLINK_FRAGMENT)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.flow.state.get().readSettled).toBe(false)
    openTestSession().claims.end(PAYLINK_FRAGMENT)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.flow.state.get()).toMatchObject({ readSettled: true, noteMissed: true })
  })

  it("settles an unanswered first read a budget after the sheet opens, as the first to read the page's clocks", async () => {
    vi.useFakeTimers()
    closeTestSession()
    openSession()
    const { page } = openTestSession()
    for (const [clock, periodMs] of [
      ["seconds", 1_000],
      ["wallClock", 30_000],
    ] as const)
      Object.defineProperty(page, clock, { value: createClock(periodMs, () => Date.now()) })
    await vi.advanceTimersByTimeAsync(45_000)
    const h = await sheet()
    expect(h.flow.state.get().readSettled).toBe(false)
    await vi.advanceTimersByTimeAsync(59_000)
    expect(h.flow.state.get().readSettled).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(h.flow.state.get()).toMatchObject({ readSettled: true, noteMissed: true })
  })

  it("reports a retried read that fails with the same error as the read before it", async () => {
    const shown: string[] = []
    const off = onReported((p) => void shown.push(p.message))
    const h = await sheet()
    const down = new Error("wallet down")
    await h.reads.fail(down)
    expect(h.flow.state.get().readSettled).toBe(true)
    h.flow.retryRead()
    await h.reads.fail(down)
    expect(h.flow.state.get().readSettled).toBe(true)
    expect(shown).toHaveLength(2)
    off()
  })

  it("counts the reads' budget from the last read that answered", async () => {
    vi.useFakeTimers()
    closeTestSession()
    openSession()
    const h = await sheet()
    for (let read = 0; read < 3; read++) {
      await vi.advanceTimersByTimeAsync(45_000)
      await h.reads.answer(fresh(), true)
    }
    expect(h.flow.state.get().readSettled).toBe(false)
  })

  it("records why a claim failed and reopens the prompt behind the error sheet", async () => {
    const shown: string[] = []
    const off = onReported((p) => void shown.push(p.message))
    const h = await sheet()
    await h.reads.answer(fresh())
    h.flow.claim(false, Promise.resolve())
    h.claim.end(new Error("refused"))
    await vi.waitFor(() => expect(h.flow.state.get().claiming).toBe(false))
    expect(h.claims().reasons.has(PAYLINK_FRAGMENT)).toBe(true)
    expect(shown).toHaveLength(1)
    expect(h.inputs.onDone).not.toHaveBeenCalled()
    off()
  })

  it.each([
    [
      "a funding refusal",
      new WalletError("registration.fundingUncovered"),
      "registration.fundingUncovered",
      { error: { code: "registration.fundingUncovered" } },
      true,
    ],
    [
      "a window that has not opened",
      new WalletError("paylink.windowNotOpen", undefined, {
        cause: new Error("execution reverted: window not open"),
      }),
      "paylink.windowNotOpen",
      {
        title: errorCatalog["paylink.windowNotOpen"].title,
        message: errorCatalog["paylink.windowNotOpen"].words,
      },
      undefined,
    ],
    [
      "a window that has closed",
      new WalletError("paylink.windowClosed", undefined, {
        cause: new Error("Invalid expiration timestamp"),
      }),
      "paylink.windowClosed",
      {
        title: errorCatalog["paylink.windowClosed"].title,
        message: errorCatalog["paylink.windowClosed"].words,
      },
      undefined,
    ],
    [
      "a window revert its send left uncoded",
      new Error("Invalid expiration timestamp"),
      "unknown",
      { message: errorCatalog.unknown.words },
      true,
    ],
  ] as const)(
    "keeps %s's code as the tapped link's reason and shows that code's entry",
    async (_, error, code, entry, showReport) => {
      const shown: ErrorModalPayload[] = []
      const off = onReported((p) => void shown.push(p))
      const h = await sheet()
      await h.reads.answer(fresh())
      h.flow.claim(false, Promise.resolve())
      h.claim.end(error)
      await vi.waitFor(() => expect(h.flow.state.get().claiming).toBe(false))
      off()
      expect(h.claims().reasons.get(PAYLINK_FRAGMENT)).toBe(code)
      expect(shown).toMatchObject([{ context: "paylink:claim", ...entry }])
      expect(shown[0]?.showReport).toBe(showReport)
    },
  )

  it("stops Home's own claim again when the user closes a tapped claim's prompt", async () => {
    const h = await sheet({ requested: true })
    openTestSession().claims.decline(PAYLINK_FRAGMENT)
    await h.reads.answer(fresh())
    h.flow.claim(false, Promise.resolve())
    expect(h.claims().declined.has(PAYLINK_FRAGMENT)).toBe(false)
    h.claim.end(Object.assign(new Error("closed"), { name: "NotAllowedError" }))
    await vi.waitFor(() => expect(h.flow.state.get().claiming).toBe(false))
    expect(h.claims().declined.has(PAYLINK_FRAGMENT)).toBe(true)
    expect(h.claims().reasons.size).toBe(0)
  })

  it("hands a claim the node already has off with no failure", async () => {
    const h = await sheet()
    await h.reads.answer(fresh())
    h.flow.claim(false, Promise.resolve())
    h.claim.end(new TxInFlightError("0xclaim", new Error("lost")))
    await vi.waitFor(() => expect(h.inputs.onDone).toHaveBeenCalledOnce())
    expect(h.claims().reasons.size).toBe(0)
  })

  it("reports a failure after the hand-off only on the review", async () => {
    const h = await sheet()
    await h.reads.answer(fresh())
    h.flow.claim(false, Promise.resolve())
    h.flow.handOff()
    h.claim.end(new Error("refused"))
    await vi.waitFor(() => expect(h.claims().reasons.has(PAYLINK_FRAGMENT)).toBe(true))
    expect(h.flow.state.get().claiming).toBe(true)
  })

  it("starts no second claim of a link at work", async () => {
    const h = await sheet()
    await h.reads.answer(fresh())
    h.flow.claim(false, Promise.resolve())
    expect(h.flow.claim(false, Promise.resolve())).toBe(false)
  })

  it("reports a claim tapped before the wallet is ready under its code, and starts none", async () => {
    const shown: unknown[] = []
    const off = onReported((p) => void shown.push(p.error))
    const h = await sheet({ claimDeps: undefined })
    await h.reads.answer(fresh())
    expect(h.flow.claim(false, Promise.resolve())).toBe(false)
    expect(shown).toEqual([expect.objectContaining({ code: "wallet.notReady" })])
    expect(h.claim.calls).toBe(0)
    off()
  })

  it("refuses a claim to Ethereum before the wallet is ready under its code", async () => {
    const h = await sheet({ claimDeps: undefined })
    await h.reads.answer(fresh())
    await expect(h.flow.claimToL1({} as never, () => {})).rejects.toMatchObject({
      code: "wallet.notReady",
    })
  })

  it("shows nothing for a link already claiming, unless its review was asked for", async () => {
    openTestSession().claims.start(PAYLINK_FRAGMENT)
    expect((await sheet()).inputs.onDone).toHaveBeenCalledOnce()
    expect((await sheet({ requested: true })).inputs.onDone).not.toHaveBeenCalled()
  })

  it("clears a fragment that does not decode and closes", async () => {
    const onDone = vi.fn()
    stashClaimLink(tabStash, "not-a-link")
    openClaimFlow(openTestSession(), "not-a-link", () => ({
      requested: false,
      onDone,
      claimDeps: undefined,
      chainNow: 0,
      funding: null,
      detecting: false,
    })).start(new AbortController().signal)
    expect(onDone).toHaveBeenCalledOnce()
    expect(peekClaimStash(tabStash)).toBeNull()
  })

  it("publishes what the sheet decided of the link's funding as it reacts and as it ends", async () => {
    const checking = { fragment: PAYLINK_FRAGMENT, state: "checking" } as const
    const h = await sheet({ funding: checking })
    expect(h.claims().funding).toEqual(checking)
    h.inputs.funding = { fragment: PAYLINK_FRAGMENT, state: "review", amount: 5n }
    h.end()
    expect(h.claims().funding).toEqual(h.inputs.funding)
  })

  it("gives up deciding whether the link funds a registration only while it still decides", async () => {
    vi.useFakeTimers()
    const deciding = await sheet({ detecting: true })
    const decided = await sheet({ detecting: false })
    // A 4x-throttled phone decided 16.2 s after the sheet opened (ZKM-2201).
    await vi.advanceTimersByTimeAsync(16_200)
    expect(deciding.flow.state.get().detectExpired).toBe(false)
    await vi.advanceTimersByTimeAsync(DETECT_BUDGET_MS - 16_200)
    expect(deciding.flow.state.get().detectExpired).toBe(true)
    expect(decided.flow.state.get().detectExpired).toBe(false)
  })

  it("never gives up on a sheet that closed before the budget", async () => {
    vi.useFakeTimers()
    const h = await sheet({ detecting: true })
    h.end()
    await vi.advanceTimersByTimeAsync(DETECT_BUDGET_MS + 1_000)
    expect(h.flow.state.get().detectExpired).toBe(false)
  })

  it("decides whether to give up once, at the budget", async () => {
    vi.useFakeTimers()
    const h = await sheet({ detecting: false })
    await vi.advanceTimersByTimeAsync(DETECT_BUDGET_MS + 1_000)
    h.inputs.detecting = true
    await vi.advanceTimersByTimeAsync(2_000)
    expect(h.flow.state.get().detectExpired).toBe(false)
  })
})

describe("the claim sheet of a ticket signup's link", () => {
  it("re-reads the signup at the tap: terms that lapsed claim nothing", async () => {
    const h = await sheet({}, ticket())
    await h.reads.answer(fresh())
    expect(h.flow.claim(true, Promise.resolve())).toBe(true)
    openTestSession().claims.end(PAYLINK_FRAGMENT)
    await seedRegistration(pendingRecord({ terms: ticket({ deadline: 1 }) }))
    expect(h.flow.claim(true, Promise.resolve())).toBe(false)
  })

  it("hands back the deposit the link was to pay once a fresh read finds it closed, once", async () => {
    readEarlier()
    const h = await sheet({}, ticket({ paylinkDeposit: true }))
    expect(h.released).toEqual([])
    await h.reads.answer(fresh({ status: "claimed" }))
    await vi.waitFor(() => expect(h.reads.tick).not.toBe(noTick))
    h.reads.tick(1_100)
    expect(h.released).toEqual([SIPA])
  })

  it("hands back the deposit of a link read closed while a claim ran, once that claim fails", async () => {
    vi.useFakeTimers()
    readEarlier()
    const h = await sheet({}, ticket({ paylinkDeposit: true }))
    await h.reads.answer(fresh(), true)
    expect(h.flow.claim(false, Promise.resolve(), false)).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    await h.reads.answer(fresh({ status: "claimed" }))
    expect(h.released).toEqual([])
    h.claim.end(new Error("refused"))
    await vi.waitFor(() => expect(h.released).toEqual([SIPA]))
  })

  it("hands back the deposit of a link whose window closes on a chain tick", async () => {
    readEarlier()
    const h = await sheet({}, ticket({ paylinkDeposit: true }))
    await h.reads.answer(fresh({ claimableUntil: 2_000 }))
    await vi.waitFor(() => expect(h.reads.tick).not.toBe(noTick))
    h.reads.tick(1_500)
    expect(h.released).toEqual([])
    h.reads.tick(2_500)
    expect(h.released).toEqual([SIPA])
  })

  it("keeps a registration whose burn is on its way", async () => {
    readEarlier()
    const h = await sheet({}, ticket({ paylinkDeposit: true }))
    await burn("submitting")
    await h.reads.answer(fresh({ status: "claimed" }))
    expect(h.released).toEqual([])
  })

  it("hands off as Home's own claim of the link starts, unless its review was asked for", async () => {
    const shown = await sheet({ requested: true }, ticket())
    const own = await sheet({}, ticket())
    openTestSession().claims.start(PAYLINK_FRAGMENT)
    expect(own.inputs.onDone).toHaveBeenCalledOnce()
    expect(shown.inputs.onDone).not.toHaveBeenCalled()
  })

  it("keeps the review of a tapped retry after Home's own claim ended", async () => {
    openTestSession().claims.start(PAYLINK_FRAGMENT)
    openTestSession().claims.end(PAYLINK_FRAGMENT)
    const h = await sheet({}, ticket())
    await h.reads.answer(fresh())
    expect(h.flow.claim(true, Promise.resolve())).toBe(true)
    expect(h.inputs.onDone).not.toHaveBeenCalled()
  })

  it("clears a link a completed signup spent, once its claim's burn went out", async () => {
    const h = await sheet({}, ticket())
    await seedRegistration(pendingRecord({ terms: ticket(), phase: "confirmed" }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(peekClaimStash(tabStash)).toBe(PAYLINK_FRAGMENT)
    await burn("done")
    await vi.waitFor(() => expect(peekClaimStash(tabStash)).toBeNull())
    expect(h.inputs.onDone).toHaveBeenCalled()
  })

  it("keeps a closed signup's link whose claim never burned", async () => {
    const h = await sheet({}, ticket())
    await burn("failed")
    await seedRegistration(pendingRecord({ terms: ticket(), phase: "failed_taken" }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(peekClaimStash(tabStash)).toBe(PAYLINK_FRAGMENT)
    expect(h.inputs.onDone).not.toHaveBeenCalled()
  })
})
