// @vitest-environment node
// The link codec's byte checks need one realm, which jsdom splits.
/**
 * The visitor page's flow: when it starts the voucher read and with which token, a link the chain's
 * time has closed, the signup a link elsewhere sent here for, the ticket step's one report, and
 * the ticket intent a leave drops.
 */
import { beforeEach, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { Network, REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import {
  linkVouchers,
  memoryStore,
  peekTicketSignup,
  queries,
  service as realService,
  stashPastUserLink,
  stashTicketSignup,
  type ChainTime,
  type GoldenTicketOffer,
} from "@obsidion/front-core/headless"
import type { LinkPageState } from "../../../src/flows/paylink/linkPageTransition"
import { linkIdentity } from "../../../src/flows/paylink/linkIdentity"
import { NAME_SCHEDULE } from "../../../src/flows/paylink/ticketContinuation"
import {
  openVisitorFlow,
  type VisitorInputs,
  type VisitorSession,
} from "../../../src/flows/paylink/visitorFlow"
import type { PaymentLink } from "../../../src/paylink/types"
import type { PastUserVerified } from "../../../src/registration/pastUser"
import { PAYLINK_FRAGMENT } from "../../fixtures/scanPayloads"

const tab = new Map<string, string>()
const tabStash = {
  get: (key: string) => tab.get(key) ?? null,
  set: (key: string, value: string) => void tab.set(key, value),
  remove: (key: string) => void tab.delete(key),
}

/** A real Service that builds once `up` runs. */
function service<T>(value: T) {
  const when = memoryStore(false)
  const built = realService(
    "fake",
    { from: [], when: when.readonly, retry: "manual" },
    async () => value,
  )
  return Object.assign(built, { up: () => when.set(true) })
}

const TICKET: GoldenTicketOffer = { threshold: "1", schedule: { fee: "5", minDeposit: "0" } }
/** A threshold no link's note reaches. */
const OUT_OF_REACH: GoldenTicketOffer = { ...TICKET, threshold: (10n ** 30n).toString() }

const registrations = (records: unknown[] = []) => ({
  view: memoryStore({ records, loaded: true, failed: false }).readonly,
})

function world(offer: GoldenTicketOffer | null = null, over: Partial<PaymentLink> = {}) {
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: Date.now })
  /** Each voucher read the page started, with the token it read with. */
  const reads: { token: string | undefined; answer: (uses: number) => void }[] = []
  const chainClock = memoryStore<ChainTime | undefined>(undefined)
  const services = { wallet: service({}), contractService: service({}) }
  const session = {
    ...services,
    registrations: registrations(),
    withdrawals: { list: memoryStore({ records: [], hydrated: true }).readonly },
    device: memoryStore({ loaded: true, ticketSignups: new Map() }).readonly,
    pastUser: {
      state: memoryStore<{ verified: PastUserVerified | undefined }>({ verified: undefined }),
    },
    linkVouchers: linkVouchers(
      query,
      services,
      (_fragment, token) => new Promise<number>((answer) => reads.push({ token, answer })),
    ),
    page: {
      ticketOffer: query<[], GoldenTicketOffer | null>("ticketOffer", {
        load: async () => offer,
      })(),
      chainClock: chainClock.readonly,
      config: { network: Network.SANDBOX, rpId: "wallet.test" },
      platform: { storage: { tabStash } },
    },
  }
  const link: PaymentLink = {
    url: `https://wallet.test/link#${PAYLINK_FRAGMENT}`,
    fragment: PAYLINK_FRAGMENT,
    amount: "25",
    status: "unclaimed",
    flavor: "direct",
    claimableFrom: 0,
    ...over,
  }
  const linkPage = memoryStore<LinkPageState>({
    link,
    unsupported: false,
    handoff: false,
    statusSettled: false,
    noteMissed: false,
  })
  const analytics = { markLink: vi.fn(), ticketStarted: vi.fn(), chose: vi.fn() }
  /** Each channel the page filed the visit under. */
  const marked = () => new Set(analytics.markLink.mock.calls.map(([channel]) => channel))
  const inputs: VisitorInputs = {
    session: session as unknown as VisitorInputs["session"],
    sentHere: false,
    analytics,
  }
  const open = () => {
    const flow = openVisitorFlow(
      { session: session as unknown as VisitorSession, linkPage: linkPage.readonly, link },
      () => inputs,
    )
    const leave = new AbortController()
    flow.start(leave.signal)
    return { flow, leave: () => leave.abort() }
  }
  /** The status reads are over, with the link as they left it. */
  const settle = async (seen: Partial<PaymentLink> = {}) => {
    linkPage.set({ ...linkPage.get(), link: { ...link, ...seen }, statusSettled: true })
    await vi.advanceTimersByTimeAsync(0)
  }
  const up = async () => {
    session.wallet.up()
    session.contractService.up()
    await vi.advanceTimersByTimeAsync(0)
  }
  /** The last voucher read answers. */
  const answer = async (uses: number) => {
    reads.at(-1)!.answer(uses)
    await vi.advanceTimersByTimeAsync(0)
  }
  /** The chain's time moves. */
  const tick = async (seconds: number) => {
    chainClock.set({ seconds } as ChainTime)
    await vi.advanceTimersByTimeAsync(0)
  }
  return { session, inputs, analytics, marked, reads, open, settle, up, answer, tick }
}

beforeEach(() => {
  vi.useFakeTimers()
  tab.clear()
})

it("starts the voucher read once the status reads settle and the Services are ready, with the token it held then", async () => {
  const w = world()
  const { flow } = w.open()
  await w.up()
  expect(w.reads).toHaveLength(0)
  await w.settle()
  expect(w.reads.map((r) => r.token)).toEqual([undefined])
  // A token the page's reads find later doesn't start the read again.
  await w.settle({ tokenAddress: "0x" + "cd".repeat(20) })
  expect(w.reads).toHaveLength(1)
  expect(flow.state.get().voucher).toEqual({ token: undefined })
})

it("waits for both Services before the voucher read, so its deadline bounds the read alone", async () => {
  const w = world()
  w.open()
  await w.settle({ tokenAddress: "0xtoken" })
  w.session.wallet.up()
  await vi.advanceTimersByTimeAsync(0)
  expect(w.reads).toHaveLength(0)
  w.session.contractService.up()
  await vi.advanceTimersByTimeAsync(0)
  expect(w.reads.map((r) => r.token)).toEqual(["0xtoken"])
})

it("reads no voucher for a link the chain's time has closed", async () => {
  const w = world(null, { claimableUntil: 100 })
  const { flow } = w.open()
  await w.tick(200)
  await w.up()
  await w.settle()
  expect(w.reads).toHaveLength(0)
  expect(flow.state.get().voucher).toBeNull()
})

it("opens the ticket signup a link elsewhere sent here for, once the ticket is eligible", async () => {
  const w = world(TICKET)
  w.inputs.sentHere = true
  const { flow } = w.open()
  await w.up()
  await w.settle()
  expect(flow.state.get().signup).toBe(false)
  await w.answer(1)
  expect(flow.state.get()).toMatchObject({ signup: true, ticketSignup: true })
  expect(peekTicketSignup(tabStash)).toMatchObject({ fragment: PAYLINK_FRAGMENT, threshold: "1" })
  expect(w.analytics.chose).toHaveBeenCalledExactlyOnceWith("account", true)
  expect(w.analytics.ticketStarted).toHaveBeenCalledOnce()
  // The page reacting again neither starts the signup again nor reports the step twice.
  await w.tick(1)
  expect(w.analytics.chose).toHaveBeenCalledOnce()
  expect(w.analytics.ticketStarted).toHaveBeenCalledOnce()
  // Back from it stays on the choice.
  flow.exitSignup()
  await w.tick(2)
  expect(flow.state.get().signup).toBe(false)
})

const { earned_tag, standard } = REGISTRATION_SCHEDULE_DEFAULTS
const PAST_USER: PastUserVerified = {
  account: "0x00000000000000000000000000000000000000aa",
  proof: "0x01",
  publicInputs: ["0x02", "0x03", "0x04", "0x05"],
}
it.each([
  ["the paid signup for a note below the threshold", OUT_OF_REACH, undefined, { paid: true }],
  [
    "the past-user check's link on its earned grant, never on the ticket it is eligible for",
    TICKET,
    PAST_USER,
    {
      paid: true,
      pastUser: true,
      feeWaived: true,
      schedule: { fee: earned_tag.fee.toString(), minDeposit: earned_tag.min.toString() },
    },
  ],
  [
    "the past-user check's link at the name's own price once its grant is spent",
    TICKET,
    { ...PAST_USER, spent: true },
    {
      paid: true,
      pastUser: true,
      schedule: { fee: standard.fee.toString(), minDeposit: standard.min.toString() },
    },
  ],
] as const)("opens %s, sent here from elsewhere", async (_, fixture, verified, marker) => {
  const w = world(fixture)
  w.inputs.sentHere = true
  if (verified) {
    stashPastUserLink(tabStash, PAYLINK_FRAGMENT)
    w.session.pastUser.state.set({ verified })
  }
  const { flow } = w.open()
  await w.up()
  await w.settle()
  await w.answer(1)
  expect(flow.state.get()).toMatchObject({ signup: true, ticketSignup: true })
  expect(peekTicketSignup(tabStash)).toMatchObject({ fragment: PAYLINK_FRAGMENT, ...marker })
  expect(peekTicketSignup(tabStash)?.feeWaived).toBe("feeWaived" in marker || undefined)
  // A past user's link keeps the channel the visit arrived on.
  expect(w.marked()).toEqual(new Set([verified ? "welcome_back" : "ticket"]))
  expect(w.analytics.chose).toHaveBeenCalledExactlyOnceWith("account", false)
  expect(w.analytics.ticketStarted).toHaveBeenCalledOnce()
})

it.each([
  ["a ticket's link files the visit under the ticket", false, "ticket"],
  ["the past-user check's link keeps the welcome_back channel", true, "welcome_back"],
] as const)("back in a signup after the passkey's reload, %s", async (_, pastUser, channel) => {
  const w = world(TICKET)
  if (pastUser) stashPastUserLink(tabStash, PAYLINK_FRAGMENT)
  stashTicketSignup(tabStash, { fragment: PAYLINK_FRAGMENT, paid: true, schedule: NAME_SCHEDULE })
  w.session.registrations = registrations([
    {
      phase: "awaiting_deposit",
      startTime: 1,
      l2Address: "0x01",
      terms: { paylinkId: linkIdentity(PAYLINK_FRAGMENT) },
    },
  ])
  const { flow } = w.open()
  await w.up()
  await w.settle()
  await w.answer(1)
  expect(flow.state.get()).toMatchObject({ signup: true, ticketSignup: true })
  expect(w.marked()).toEqual(new Set([channel]))
})

it("drops an uncommitted ticket intent on Back and on leaving, and keeps one the ticket paid for", async () => {
  const w = world(TICKET)
  const { flow, leave } = w.open()
  await w.up()
  await w.settle()
  await w.answer(1)
  expect(flow.startSignup()).toBe(true)
  expect(peekTicketSignup(tabStash)).not.toBeNull()
  flow.exitSignup()
  expect(peekTicketSignup(tabStash)).toBeNull()
  expect(flow.state.get()).toMatchObject({ signup: false, ticketSignup: false })

  flow.startSignup()
  leave()
  expect(peekTicketSignup(tabStash)).toBeNull()

  const again = w.open()
  await vi.advanceTimersByTimeAsync(0)
  expect(w.reads).toHaveLength(2)
  await w.answer(1)
  expect(again.flow.startSignup()).toBe(true)
  // The signup handed the page to the account's session, which holds the ticket's registration.
  w.inputs.session = {
    registrations: registrations([
      {
        phase: "awaiting_deposit",
        startTime: 1,
        l2Address: "0x01",
        terms: { paylinkId: linkIdentity(PAYLINK_FRAGMENT) },
      },
    ]),
  } as unknown as VisitorInputs["session"]
  again.leave()
  expect(peekTicketSignup(tabStash)).toMatchObject({ fragment: PAYLINK_FRAGMENT })
})
