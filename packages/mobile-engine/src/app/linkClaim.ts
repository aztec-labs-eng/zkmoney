// The paylink the app opened last, as the claim sheet reads it, and its claim (internal-docs/mobile/README.md,
// "Claiming a paylink"). The fragment stays in here: the view carries only what the reads found.
import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  REGISTRATION_SCHEDULE_DEFAULTS,
  WALLET_TOKEN_SYMBOL,
  tokenDecimalsForNetwork,
  type Network,
} from "@obsidion/core/constants"
import { bestEffort, bestEffortSync, WalletError } from "@obsidion/core/errors"
import {
  derived,
  isTicketSignupCreating,
  loadRecords,
  memoryStore,
  TxInFlightError,
  UNREAD,
  valueOf,
  within,
  type ArrivalGrid,
  type ChainTime,
  type GoldenTicketOffer,
  type OperationRecord,
  type QueryState,
  type ReadonlyStore,
  type TicketSignupStash,
} from "@obsidion/front-core/headless"
import {
  decodeLinkFragment,
  encodePaylinkInline,
  LinkKind,
  resolveShortPaylink,
} from "@obsidion/sdk"
import {
  CLAIM_IO,
  openClaimFlow,
  type ClaimFlowSession,
  type ClaimInputs,
  type ClaimState,
} from "@obsidion/wallet-features/flows/paylink/claimFlow"
import {
  readBefore,
  seededLink,
  watchLink,
} from "@obsidion/wallet-features/flows/paylink/linkStatus"
import type { SponsoredPaylinkDeps } from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import {
  ticketSignupCommitted,
  ticketSignupContinuation,
} from "@obsidion/wallet-features/flows/paylink/ticketContinuation"
import {
  claimLinkId,
  claimRefused,
  ticketClaimGate,
  ticketClaimView,
} from "@obsidion/wallet-features/flows/paylink/ticketClaim"
import {
  ticketSignupAttempt,
  ticketSignupMarker,
  ticketSplitQuote,
} from "@obsidion/wallet-features/flows/paylink/ticketSignup"
import { ticketKnownSpent } from "@obsidion/wallet-features/flows/paylink/ticketSpent"
import { linkBaseUnits } from "@obsidion/wallet-features/flows/paylink/ticketThresholdUnits"
import { until } from "@obsidion/wallet-features/operations/operations"
import { selectClaimOffer } from "@obsidion/wallet-features/paylink/claimOffer"
import { secondsToOpeningBlock } from "@obsidion/wallet-features/paylink/claimWindow"
import { VOUCHER_ANSWER_MS } from "@obsidion/wallet-features/paylink/linkVoucher"
import type { PaylinkSignupQuote } from "@obsidion/wallet-features/paylink/paylinkSignupQuote"
import { offerFailed, shownOffer } from "@obsidion/wallet-features/paylink/ticketOffer"
import { ticketSplitSchedule } from "@obsidion/wallet-features/paylink/ticketSplit"
import type { PaymentLink } from "@obsidion/wallet-features/paylink/types"
import { visitorChoice } from "@obsidion/wallet-features/paylink/visitorChoice"
import { formatUnits, parseUnits } from "viem"
import type {
  EngineFailure,
  LinkAmount,
  LinkClaim,
  LinkClaimRun,
  LinkSignUp,
  LinkSplit,
  NoTicket,
  Sent,
} from "../protocol"
import { lookUpShortLink, type HeldLink } from "./links"
import type { MobilePage } from "./session"

/** What a claim reads of the signed-in account. */
export interface ClaimAccount {
  /** The account's Session, which the shared claim flow runs in. */
  session: ClaimFlowSession
  /** What the claim pays through: the Session, on the account's rollup. */
  deps: SponsoredPaylinkDeps
}

export interface LinkClaimDeps {
  /** The paylink the app opened last. */
  shown: ReadonlyStore<HeldLink | undefined>
  /** The booted wallet's page, whose wallet reads a link before any sign-in. */
  page: ReadonlyStore<MobilePage | undefined>
  account: ReadonlyStore<ClaimAccount | undefined>
  now: () => number
  /** A claim's failure, as the app hears it. */
  failed(e: unknown): EngineFailure
}

export interface LinkClaims {
  /** The `linkClaim` Store. */
  view: ReadonlyStore<LinkClaim | undefined>
  /** What a claim of the shown link moves, for its payment's run: the amount and who sent it. */
  about(): { amount: string; tag?: string }
  /**
   * Claims the shown paylink `id` to the signed-in account. Resolves once it is in a block. A link
   * whose ticket signed the account up pays its registration with the claim.
   */
  claim(id: string): Promise<Sent>
  /**
   * What the last claim of the shown paylink `id` left the account, as decimal text, when it also
   * paid for the account's @tag; undefined when it got the whole paylink.
   */
  received(id: string): string | undefined
  /**
   * The marker a sign-up from the shown paylink `id` stashes while the link pays for the @tag,
   * its golden ticket or the tag's own price; null while it pays nothing toward the account.
   */
  ticket(id: string): TicketSignupStash | null
  /**
   * The marker of the shown paylink whose interrupted sign-up made the passkey `credentialId`: its
   * log-in goes on with that sign-up's claim.
   */
  resuming(credentialId: string): TicketSignupStash | undefined
  /** Reads the shown paylink `id` again in the account's Session, once the reads missed its note. */
  readAgain(id: string): void
  close(): void
}

/**
 * What the reads of the shown link found, before the chain's time places it: the claim flow's state
 * once an account is signed in, and the page's own reads before.
 */
export interface LinkRead
  extends Pick<ClaimState, "link" | "seedOnly" | "readSettled" | "noteMissed"> {
  held: HeldLink
  refused?: LinkClaim["refused"]
  claim?: LinkClaimRun
  /** The @tag the link's claim paid for, while the network sweeps the registration's deposit. */
  registering?: string | undefined
  /** The link's full fragment, once a short link's lookup gave it. */
  fragment?: string
  /** What decides a sign-up's offer while nobody is signed in. */
  visitor?: VisitorReads
}

/** The reads a sign-up's offer takes, as the web's visitor page reads them. */
export interface VisitorReads {
  ticketOffer: QueryState<GoldenTicketOffer | null>
  /** The link's voucher read, once its status reads are over. */
  voucher?: QueryState<number>
  /** This phone saw the link's ticket refused as spent. */
  spent: boolean
  /** The passkey of the account an interrupted sign-up bound the link to. */
  bound?: string | undefined
  /** The active deployment's withdrawal fee, which the claim's burn pays; null once its read failed. */
  withdrawalFee?: bigint | null
}

/**
 * What a drawn @tag's registration is signed for, which a link with no ticket pays: the app's
 * sign-up always draws its tag, and the claim burns the signed terms, never the marker's.
 */
const DRAWN_SCHEDULE = REGISTRATION_SCHEDULE_DEFAULTS.earned_tag

/** What a @tag the person picks is signed for, as a chosen name, which a link with no ticket pays. */
const CHOSEN_SCHEDULE = REGISTRATION_SCHEDULE_DEFAULTS.standard

const amountOf = (atomic: bigint | string, decimals: number): LinkAmount => ({
  atomic: atomic.toString(),
  symbol: WALLET_TOKEN_SYMBOL,
  decimals,
})

/**
 * What a sign-up from the link offers, by the web visitor page's rules (wallet-features'
 * `visitorChoice`), and the marker of how the link pays for the @tag. An eligible ticket pays the
 * tag. Else a link that can pay its own claim pays the drawn tag's own price when its note covers it.
 * Else the link pays nothing toward the account: the sign-up is the app's own, and the link is
 * claimed to the account after. A link an interrupted sign-up bound to an account offers that
 * account's log-in instead. Undefined while the page reads what decides it.
 */
export function linkSignUp(read: LinkRead, decimals: number): SignUpRead | undefined {
  const found = signUpOffer(read, decimals)
  const credentialId = read.visitor?.bound
  if (!credentialId || !found || found.view.offer === "unread") return found
  // The ticket may be spent on the bound account, so only its passkey goes on.
  return { ...found, view: { offer: "resume", credentialId } }
}

/** A sign-up's offer, and the marker of how the link pays for it. */
interface SignUpRead {
  view: LinkSignUp
  marker?: TicketSignupStash
}

function signUpOffer(read: LinkRead, decimals: number): SignUpRead | undefined {
  const { link, visitor, fragment } = read
  if (!link || !visitor || !fragment || read.refused || link.status !== "unclaimed")
    return undefined
  if (offerFailed(visitor.ticketOffer)) return { view: { offer: "unread" } }
  const amount = linkBaseUnits(link.amount, decimals)
  const choice = visitorChoice({
    offered: shownOffer(visitor.ticketOffer),
    spent: visitor.spent,
    voucher: visitor.voucher ?? UNREAD.get(),
    unclaimed: true,
    amount,
    withdrawal: undefined,
    cashOut: false,
    resumable: false,
  })
  const { offer } = choice
  if (choice.failed) return { view: { offer: "unread" } }
  if (offer === undefined || !choice.known) return undefined
  // A link with no voucher can't pay for its own claim, so it can't pay for the tag either.
  if (!choice.canCashOut) return { view: { offer: "none", why: "noVoucher" } }
  if (amount === undefined) return read.readSettled ? { view: { offer: "unread" } } : undefined
  const ticket = choice.eligibility === "eligible"
  const marker = ticketSignupMarker({
    fragment,
    link,
    amount,
    offer,
    paid: !ticket,
    pastUser: false,
    waived: false,
  })
  const { withdrawalFee } = visitor
  // The tag's price is offered only once the split shows the note covers it.
  if (!ticket && withdrawalFee === null) return { view: { offer: "unread" } }
  /** The split's quote under `schedule`, the ticket's own when none. */
  const priced = (schedule: typeof DRAWN_SCHEDULE | undefined) => {
    return ticketSplitQuote({
      stash: marker,
      schedule: ticketSplitSchedule(marker, schedule),
      withdrawalFee: withdrawalFee ?? undefined,
      beforePasskey: true,
      waived: ticket,
    })
  }
  const quote = priced(ticket ? undefined : DRAWN_SCHEDULE)
  const split = quote && splitOf(quote, decimals)
  if (ticket) return { view: { offer: "ticket", ...(split && { split }) }, marker }
  if (!quote) return undefined
  if (quote.covers !== true || !split) return { view: { offer: "none", why: "short" } }
  const why: NoTicket =
    visitor.spent && shownOffer(visitor.ticketOffer)
      ? "spent"
      : offer === null
      ? "noOffer"
      : "belowThreshold"
  const chosen = priced(CHOSEN_SCHEDULE)
  const chosenAll = chosen?.covers === true ? splitOf(chosen, decimals) : undefined
  // Before the passkey the sweep fee is unread, so each quote counts its whole fee as the network's.
  // A chosen name's price is what it costs above the drawn tag's.
  const chosenSplit = chosenAll && {
    tag: amountOf(BigInt(chosenAll.network.atomic) - BigInt(split.network.atomic), decimals),
    network: split.network,
    balance: chosenAll.balance,
  }
  return { view: { offer: "paid", split, ...(chosenSplit && { chosenSplit }), why }, marker }
}

/** The review rows of a priced split, as the web's paylink sign-up shows them; none until the note covers it. */
function splitOf(quote: PaylinkSignupQuote, decimals: number): LinkSplit | undefined {
  if (quote.youReceive === undefined) return undefined
  return {
    tag: amountOf(quote.tagFee ?? 0n, decimals),
    network: amountOf(quote.networkFee + quote.provingFee, decimals),
    balance: amountOf(quote.youReceive + quote.returned, decimals),
  }
}

/** The chain's time, and when the phone heard it. */
export interface HeardTime extends ChainTime {
  at: number
}

const toSecond = (ms: number) => Math.round(ms / 1000) * 1000

/**
 * When the block that opens the window `wait` seconds past `time` lands, by the phone's clock. On
 * the slot grid it is the same moment whenever the phone heard `time`; off it, the wait counts from
 * then.
 */
function openingBlockAt(time: HeardTime, wait: number, grid: ArrivalGrid | undefined) {
  if (!grid) return toSecond(time.at + wait * 1000)
  const now = Math.floor(time.at / 1000)
  const slots = { genesis: grid.l1GenesisTime, slotDuration: grid.slotDuration }
  return (now + secondsToOpeningBlock(time.seconds + wait, now, slots, time.lead ?? 0)) * 1000
}

/**
 * The claim sheet's view of `read`, placed by the chain's time and the rollup's slot `grid`. What
 * it offers is wallet-features' `selectClaimOffer`, the web's claim sheet's rules.
 */
export function linkClaimView(
  read: LinkRead,
  time: HeardTime | undefined,
  grid: ArrivalGrid | undefined,
  network: Network | undefined,
  signedIn: boolean,
): LinkClaim {
  const offer = selectClaimOffer({
    state: read,
    chainNow: time?.seconds,
    // The view takes none of the offer's claim fields: the page claims only on a tap, and its own
    // claim run says what the claim does.
    claims: { running: new Set(), declined: new Set(), reasons: new Map() },
    fragment: read.held.fragment,
    refused: false,
  })
  const { link, offeredWait: wait } = offer
  const decimals = network === undefined ? undefined : tokenDecimalsForNetwork(network)
  const until = link?.claimableUntil
  const signUp = !signedIn && decimals !== undefined ? linkSignUp(read, decimals) : undefined
  return {
    id: read.held.id,
    ...(read.refused && { refused: read.refused }),
    // A short link has no link to show until its lookup answers.
    reading: !read.refused && (offer.loading || (!link && !read.readSettled)),
    ...(offer.offerRetry && { noteMissed: true as const }),
    ...(link?.amount !== undefined &&
      decimals !== undefined && {
        amount: amountOf(parseUnits(link.amount, decimals), decimals),
      }),
    ...(link?.senderTag && { senderTag: link.senderTag }),
    ...(link?.memo && { memo: link.memo }),
    // A link in a token no deployment lists can't be claimed, so the sheet shows it as retired.
    status: link?.status === "unrecognized" ? "retired" : link?.status ?? "unclaimed",
    ...(wait === 0 && { open: true as const }),
    ...(time && wait != null && wait > 0 && { opensAt: openingBlockAt(time, wait, grid) }),
    ...(time && until != null && { closesAt: toSecond(time.at + (until - time.seconds) * 1000) }),
    signedIn,
    ...(read.claim && { claim: read.claim }),
    ...(read.registering && { registering: read.registering }),
    ...(signUp && { signUp: signUp.view }),
  }
}

/** How long a tap waits for a new account's records before its claim goes ahead without them. */
const RECORDS_MS = 60_000

/**
 * Waits for the account's registrations and burns. Until they load, a link whose ticket signed the
 * account up reads as an ordinary claim, which would credit the whole note and leave the @tag
 * unpaid, as the Session's ticket claim waits for them too.
 */
async function loaded(session: ClaimFlowSession) {
  const stop = new AbortController()
  const burns = until(session.withdrawals.list, (list) => list.hydrated || undefined, stop.signal)
  const records = Promise.all([loadRecords(session.registrations.view), burns])
  await bestEffort("timeout", within(records, "account records", { ms: RECORDS_MS })).finally(() =>
    stop.abort(),
  )
}

/** How long a ticket sign-up's claim waits for its registration to be ready for it. */
const ACTIVATION_MS = 60_000

/** The ticket sign-up that `fragment` pays for, as its claim reads it. */
function continuation(session: ClaimFlowSession, fragment: string) {
  const entered = session.account && valueOf(session.account)
  const address = entered ? entered.getAddress().toString() : undefined
  const burns = session.withdrawals.list.get().records
  return ticketSignupContinuation(session, fragment, address, burns)
}

/** Where the ticket sign-up that `fragment` pays for stands, as its claim reads it. */
const activation = (session: ClaimFlowSession, fragment: string) =>
  continuation(session, fragment)?.activation.state

/** The newest claim of the link `linkId` that began at or after `since`, as its Operation keeps it. */
export function lastClaim(
  records: readonly OperationRecord[],
  linkId: string | null,
  since: number,
) {
  let last: Extract<OperationRecord, { kind: "paylink-claim" }> | undefined
  for (const r of records)
    if (r.kind === "paylink-claim" && r.payload.linkId === linkId && r.startedAt >= since)
      if (!last || r.startedAt > last.startedAt) last = r
  return last
}

/**
 * When a claim of the link `linkId` that already runs began, for a sheet that starts to follow it.
 * Its Operation names the link only once the note is read. Until then `lastClaim` finds an earlier
 * try or none, so this is the first moment after that failed try, or 0.
 */
export function runningSince(records: readonly OperationRecord[], linkId: string | null): number {
  const op = lastClaim(records, linkId, 0)
  if (!op) return 0
  return op.state === "failed" ? op.startedAt + 1 : op.startedAt
}

/**
 * What the claim `op` left the account, when it also paid for the account's @tag: its note, less
 * the burn that paid the registration, which rides the claim's Operation. The part of the burn the
 * registration deposits back counts, less the bridge's dust, as in the split the sign-up quoted.
 */
export function receivedBy(
  session: Pick<ClaimFlowSession, "withdrawals" | "page">,
  op: Extract<OperationRecord, { kind: "paylink-claim" }>,
): LinkAmount | undefined {
  const burn = session.withdrawals.list
    .get()
    .records.find((w) => w.operationId === op.operationId && w.intent === "registration")
  const note = BigInt(op.payload.amountAtomic)
  if (!burn?.rawAmount || note === 0n) return undefined
  const returned = BigInt(burn.returned ?? 0)
  const back = returned > GOLDEN_TICKET_BRIDGE_REMAINDER ? returned : 0n
  return amountOf(
    note - BigInt(burn.rawAmount) + back,
    tokenDecimalsForNetwork(session.page.config.network),
  )
}

/**
 * Waits for the registration a ticket sign-up's claim pays to be ready for it: the sign-up's terms
 * land with the account's records, and a claim before then is refused.
 */
async function activated(session: ClaimFlowSession, fragment: string) {
  let stop = () => {}
  const ready = new Promise<void>((resolve) => {
    const check = () => activation(session, fragment) === "ready" && resolve()
    const stops = [
      session.registrations.view.subscribe(check),
      session.withdrawals.list.subscribe(check),
    ]
    const timer = setInterval(check, 1_000)
    stop = () => {
      for (const off of stops) off()
      clearInterval(timer)
    }
    check()
  })
  await bestEffort("timeout", within(ready, "ticket activation", { ms: ACTIVATION_MS })).finally(
    stop,
  )
}

/** The passkey of the account `fragment`'s sign-up bound; undefined for none, or an unreadable one. */
export function boundPasskey(
  { ticketKeys, config }: Pick<MobilePage, "ticketKeys" | "config">,
  fragment: string,
): string | undefined {
  const attempt = bestEffortSync(
    "unknown",
    () => ticketSignupAttempt({ device: ticketKeys }, config.rpId, fragment),
    null,
  )
  return attempt && !isTicketSignupCreating(attempt) ? attempt.credentialId : undefined
}

/** The full fragment a short paylink stands for, once its create landed; undefined once refused. */
const lookUp = (page: MobilePage, seed: Uint8Array, signal: AbortSignal) =>
  lookUpShortLink(
    page,
    seed,
    { wallet: page.wallet, contractService: page.contractService },
    async (linkSeed, _signal, { wallet, contractService }) => {
      const params = await resolveShortPaylink({ node: wallet.node, contractService }, linkSeed)
      return params && encodePaylinkInline(params)
    },
    signal,
  )

/**
 * Reads the paylink the app opened last: on the page's own wallet while nobody is signed in, and
 * through wallet-features' claim flow in the account's Session once one is, which also claims it.
 * A sign-in reads the link again in the Session.
 */
export function openLinkClaims(deps: LinkClaimDeps): LinkClaims {
  const read = memoryStore<LinkRead | undefined>(undefined)
  const chain = memoryStore<HeardTime | undefined>(undefined)
  const grid = memoryStore<ArrivalGrid | undefined>(undefined)
  const view = derived(
    [read, chain, grid, deps.page, deps.account],
    (r, time, slots, page, account) =>
      r && linkClaimView(r, time, slots, page?.config.network, !!account),
  )
  /** The claim flow of the shown link, while an account is signed in. */
  let flow: ReturnType<typeof openClaimFlow> | undefined
  /** The claim the flow started last, which the action waits on. */
  let started: Promise<string> | undefined
  let reading: { id: string; page?: MobilePage; account?: ClaimAccount } | undefined
  let stop = () => {}
  /** Reads again what decides a sign-up's offer, while nobody is signed in. */
  let readVisitorAgain: (() => void) | undefined
  /** The account's own claim of the shown link, since its start or since the sheet first saw it. */
  let auto: { id: string; since: number } | undefined

  const update = (id: string, patch: Partial<LinkRead>) => {
    const r = read.get()
    if (r?.held.id === id) read.set({ ...r, ...patch })
  }

  const readLink = async (
    held: HeldLink,
    page: MobilePage,
    account: ClaimAccount | undefined,
    signal: AbortSignal,
  ) => {
    const set = (patch: Partial<LinkRead>) => signal.aborted || update(held.id, patch)
    let fragment: string | undefined = held.fragment
    const short = decodeLinkFragment(fragment)
    if (short) {
      fragment =
        short.kind === LinkKind.Paylink ? await lookUp(page, short.seed, signal) : undefined
      if (signal.aborted) return
      if (!fragment) return set({ refused: "unreadable", readSettled: true })
    }
    let link: PaymentLink
    try {
      link = seededLink(page, fragment)
    } catch (e) {
      const emailLocked = e instanceof WalletError && e.code === "paylink.emailUnsupported"
      const refused = emailLocked ? "emailLocked" : "unreadable"
      return set({ refused, readSettled: true })
    }
    set({ link, seedOnly: readBefore(page, fragment), fragment })
    const hear = () => {
      const time = page.chainClock.get()
      if (time) chain.set({ ...time, at: deps.now() })
    }
    const place = () => {
      const s = page.slotGrid.get()
      if (s.status === "ready") grid.set(s.value)
    }
    signal.addEventListener("abort", page.chainClock.subscribe(hear))
    signal.addEventListener("abort", page.slotGrid.subscribe(place))
    hear()
    place()
    if (!account) {
      const full = fragment
      const visitor = (patch: Partial<VisitorReads>) => {
        const current = read.get()?.visitor
        if (current) set({ visitor: { ...current, ...patch } })
      }
      /** Takes `store`'s value now and on each change. */
      const follow = <T>(store: ReadonlyStore<T>, patch: (value: T) => Partial<VisitorReads>) => {
        const take = () => visitor(patch(store.get()))
        signal.addEventListener("abort", store.subscribe(take))
        take()
      }
      set({ visitor: { ticketOffer: page.ticketOffer.get(), spent: false } })
      follow(page.ticketOffer, (ticketOffer) => ({ ticketOffer }))
      follow(page.ticketKeys, (keys) => ({
        spent: ticketKnownSpent(keys, full),
        bound: boundPasskey(page, full),
      }))
      follow(page.chain.activeWithdrawalExecutor, (s) => ({
        withdrawalFee:
          s.status === "ready" ? s.value.fee : s.status === "failed" ? null : undefined,
      }))
      // The voucher read waits for the status reads, with the token they found, as the web's does.
      let voucher: ReturnType<MobilePage["linkVouchers"]> | undefined
      const holdVoucher = () => {
        const link = read.get()?.link
        if (voucher || signal.aborted || link?.status !== "unclaimed") return
        const entry = page.linkVouchers(full, link.tokenAddress, VOUCHER_ANSWER_MS)
        voucher = entry
        follow(entry, (state) => ({ voucher: state }))
      }
      readVisitorAgain = () => {
        // Reads that missed the note's amount start over, as the web's status retry does.
        if (read.get()?.link?.amount === undefined) return reread()
        page.ticketOffer.refresh()
        page.chain.activeWithdrawalExecutor.refresh()
        voucher?.refresh()
      }
      signal.addEventListener(
        "abort",
        watchLink(
          { linkStatus: page.linkStatus, page },
          fragment,
          (fresh) => set({ link: fresh, seedOnly: false }),
          (e) => page.platform.errors.report(e, "paylink:status"),
          (noteRead) => {
            set({ readSettled: true, noteMissed: !noteRead })
            holdVoucher()
          },
        ),
      )
      return
    }
    const inputs: ClaimInputs = {
      // The sheet shows the link whatever its claim's state: no other screen carries a claim.
      requested: true,
      onDone: () => {},
      claimDeps: account.deps,
      chainNow: undefined,
      detecting: false,
      funding: null,
    }
    const claiming = openClaimFlow(account.session, fragment, () => inputs, {
      ...CLAIM_IO,
      claim: (...args) => (started = CLAIM_IO.claim(...args)),
    })
    const follow = () => {
      const { link, seedOnly, readSettled, noteMissed } = claiming.state.get()
      set({ link, seedOnly, readSettled, noteMissed })
    }
    signal.addEventListener("abort", claiming.state.subscribe(follow))
    // The account's own claim of a link that paid for its sign-up, which the web's Home makes: the
    // sheet follows it from when it is due until its Operation settles. Claim is the retry once it
    // ended without the claim.
    const { claims, operations, withdrawals, registrations } = account.session
    const linkId = claimLinkId(fragment)
    const followAuto = () => {
      if (signal.aborted) return
      const ticket = continuation(account.session, fragment)
      const registering = ticket?.activation.state === "submitted" ? ticket.record.tag : undefined
      const shown = read.get()?.claim
      // The sheet's own claim, from its tap: its payment follows it.
      if (shown && !shown.auto) return set({ registering })
      const state = claims.state.get()
      const records = operations.view.get().records
      if (state.running.has(fragment)) {
        if (auto?.id !== held.id) {
          auto = { id: held.id, since: runningSince(records, linkId) }
        }
        return set({ claim: { state: "running", auto: true }, registering })
      }
      if (auto?.id === held.id) {
        const op = lastClaim(records, linkId, auto.since)
        const refused = op?.state === "failed" && claimRefused(records, linkId)
        const reason = state.reasons.get(fragment) ?? (refused ? op.failure?.code : undefined)
        if (op?.state === "settled" && op.txHash) {
          auto = undefined
          const received = receivedBy(account.session, op)
          return set({
            claim: {
              state: "claimed",
              txHash: op.txHash,
              auto: true,
              ...(received && { received }),
            },
            registering,
          })
        }
        if (op?.state === "sent") return set({ claim: { state: "sent", auto: true }, registering })
        if (reason || refused) {
          auto = undefined
          const failure = deps.failed(new WalletError(reason ?? "tx.failed"))
          return set({ claim: { state: "failed", failure, auto: true }, registering })
        }
        if (state.declined.has(fragment)) {
          auto = undefined
          return set({ claim: undefined, registering })
        }
        // A failure a later try may get past: the Session claims again after its backoff.
        return set({ claim: { state: "running", auto: true }, registering })
      }
      // Due once the link's window opens, as the Session's own gate reads it.
      const gate = ticketClaimGate({
        activation: ticket?.activation.state,
        link: read.get()?.link ?? null,
        chainNow: chain.get()?.seconds,
        open: true,
      })
      const due = ticketClaimView(gate, state, fragment, claimRefused(records, linkId))
      if (due.kind === "claiming")
        return set({ claim: { state: "running", auto: true }, registering })
      set({ ...(shown?.state === "running" && { claim: undefined }), registering })
    }
    for (const store of [
      claims.state,
      operations.view,
      withdrawals.list,
      registrations.view,
      chain,
    ])
      signal.addEventListener("abort", store.subscribe(followAuto))
    signal.addEventListener("abort", claiming.state.subscribe(followAuto))
    signal.addEventListener(
      "abort",
      chain.subscribe(() => (inputs.chainNow = chain.get()?.seconds)),
    )
    flow = claiming
    claiming.start(signal)
    follow()
    followAuto()
  }

  /** Reads the shown link again when it, the page or the account changes. */
  const restart = () => {
    const held = deps.shown.get()
    const page = deps.page.get()
    const account = deps.account.get()
    if (
      reading?.id === held?.id &&
      reading?.page === page &&
      reading?.account === account &&
      !!reading === !!held
    )
      return
    stop()
    flow = undefined
    readVisitorAgain = undefined
    reading = held && { id: held.id, ...(page && { page }), ...(account && { account }) }
    if (!held) {
      read.set(undefined)
      return
    }
    const claim = read.get()?.held.id === held.id ? read.get()?.claim : undefined
    read.set({
      held,
      link: null,
      seedOnly: false,
      readSettled: false,
      noteMissed: false,
      ...(claim && { claim }),
    })
    if (!page) return
    const controller = new AbortController()
    stop = () => controller.abort()
    void readLink(held, page, account, controller.signal).catch((e: unknown) => {
      if (controller.signal.aborted) return
      page.platform.errors.report(e, "paylink:status")
      update(held.id, { readSettled: true })
    })
  }
  /** Reads the shown link from the start. */
  const reread = () => {
    reading = undefined
    restart()
  }
  const stops = [deps.shown, deps.page, deps.account].map((store) => store.subscribe(restart))
  restart()

  return {
    view,
    about() {
      const link = read.get()?.link
      return { amount: link?.amount ?? "", ...(link?.senderTag && { tag: link.senderTag }) }
    },
    async claim(id) {
      const held = read.get()?.held
      if (held?.id !== id)
        throw new WalletError("invariant", "the page shows no paylink by that id")
      if (!flow) throw new WalletError("invariant", "no account is signed in to claim to")
      const fragment = read.get()?.fragment
      const account = deps.account.get()
      const claims = account?.session.claims
      if (fragment && claims?.state.get().running.has(fragment))
        throw new WalletError("operation.running", "the account's own claim of the paylink runs")
      started = undefined
      // Running from the tap, through the waits for the account's records, so a sheet shown again
      // follows this claim instead of starting another.
      update(id, { claim: { state: "running" } })
      // The tap is the claim: the account's own claim of a sign-up's link no longer starts.
      if (fragment) claims?.decline(fragment)
      try {
        // A link whose ticket signed this account up pays its registration with the burn.
        if (fragment && account) await loaded(account.session)
        const funds = !!fragment && !!account && ticketSignupCommitted(account.session, fragment)
        if (funds) await activated(account.session, fragment)
        const claiming = flow.claim(funds, Promise.resolve()) ? started : undefined
        if (!claiming) {
          // Says which gate refused, for the sheet's debug line: a funded claim waits for its review.
          const review = !account?.session.withdrawals.list.get().hydrated
            ? "burns unread"
            : funds
            ? activation(account.session, fragment) ?? "none"
            : "unfunded"
          throw new WalletError("invariant", `the paylink can't be claimed now (${review})`)
        }
        const txHash = await claiming
        const records = account?.session.operations.view.get().records ?? []
        const op = records.find((r) => r.kind === "paylink-claim" && r.txHash === txHash)
        const received =
          account && op?.kind === "paylink-claim" ? receivedBy(account.session, op) : undefined
        update(id, { claim: { state: "claimed", txHash, ...(received && { received }) } })
        return { txHash }
      } catch (e) {
        // The node may hold the claim, so the chain decides, and its Operation says how it ends.
        update(id, {
          claim:
            e instanceof TxInFlightError
              ? { state: "sent" }
              : { state: "failed", failure: deps.failed(e) },
        })
        throw e
      }
    },
    received(id) {
      const r = read.get()
      const claim = r?.held.id === id ? r.claim : undefined
      if (claim?.state !== "claimed" || !claim.received) return undefined
      return formatUnits(BigInt(claim.received.atomic), claim.received.decimals)
    },
    ticket(id) {
      const r = read.get()
      const network = deps.page.get()?.config.network
      if (r?.held.id !== id || network === undefined)
        throw new WalletError("invariant", "the page shows no paylink by that id")
      const signUp = linkSignUp(r, tokenDecimalsForNetwork(network))
      if (!signUp || signUp.view.offer === "unread")
        throw new WalletError("invariant", "the shown paylink's sign-up is not read yet")
      return signUp.marker ?? null
    },
    resuming(credentialId) {
      const r = read.get()
      const network = deps.page.get()?.config.network
      const signUp = r && network !== undefined && linkSignUp(r, tokenDecimalsForNetwork(network))
      if (!signUp || signUp.view.offer !== "resume") return undefined
      return signUp.view.credentialId === credentialId ? signUp.marker : undefined
    },
    readAgain(id) {
      if (read.get()?.held.id !== id)
        throw new WalletError("invariant", "the page shows no paylink by that id")
      if (readVisitorAgain) return readVisitorAgain()
      if (!flow) throw new WalletError("invariant", "the page runs no claim flow of the paylink")
      flow.retryRead()
    },
    close() {
      stop()
      for (const off of stops) off()
    },
  }
}
