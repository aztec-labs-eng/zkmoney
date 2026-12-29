/** The sign-in screen's flow: its state, its commands, and the arrival that runs once it shows. */
import {
  boundNameGrantOwner,
  collectOnboardingKeys,
  composeWireNameHash,
  DIFFERENT_PASSKEY,
  GRANTED_REGISTRATION,
  isTicketSignup,
  isTicketSignupCreating,
  latestRegistration,
  loadedRegistrations,
  loadTicketSignupAttempt,
  lookup,
  type LookupState,
  memoryStore,
  type Navigate,
  cardKey,
  normalizeTag,
  PASSKEY_NOT_OFFERED,
  PASSKEY_NOT_ON_DEVICE,
  type PasskeyAttempt,
  peekClaimStash,
  type PendingRegistrationRecord,
  probeNameAvailability,
  type RememberedAccount,
  credentialsListedUnder,
  requireTupleField,
  reservedNameHashes,
  type SignInKey,
  type Store,
  valueOf,
  type WalletKey,
  type WalletPlatform,
  WalletError,
  STAGE_NOTHING,
} from "@obsidion/front-core/headless"
import { failureCode, type FailureCode } from "../../failureCode"
import { bestEffort } from "@obsidion/core/errors"
import type { ObsidionAccount } from "@obsidion/sdk"
import { fmt } from "../../fmt"
import copy from "../../onboarding/EnterAppScreen/EnterAppScreen.copy"
import type { AskRules } from "../../registration/registrationAsk"
import { resolveSignInTag } from "../contacts/registryResolution"
import { type AttemptGate, isGateCancelled } from "../identity/ceremonyGate"
import { pageReloads } from "../identity/passkeyAccount"
import { linkIdentity } from "../paylink/linkIdentity"
import { BY_TAG_FAILURE_CODES, diagnoseMiss, lookupPasskeyByTag } from "./findPasskeyByTag"
import {
  claimTag,
  enterWithPasskey,
  type EnterResult,
  type PasskeySignIn,
  type SignInPage,
  type SignInSession,
} from "./oxideOnboarding"
import { keyOptions, oneRowPerWallet, recordTarget, type AccountFound, type Found } from "./rowKeys"
import {
  classifyEntryFailure,
  enterOutcome,
  macHelpFor,
  missDiagnosisCard,
  NO_RETRY,
  pinnedMiss,
  refusalOf,
  reservedCard,
  walletPath,
  type Refusal,
} from "./signInSettle"
import {
  signInTransition,
  type EntryAction,
  type SignInEvent,
  type SignInState,
  type Unclaimed,
} from "./signInTransition"
import { confirmTag, reservedTagMatch, type EnteredClaim } from "./tagClaim"

/** How long Login's read runs before its button shows a spinner. */
export const SLOW_READ_MS = 500

// How the passkey was picked: the browser's list, or pinned to a typed tag or a remembered account.
const LOGIN_METHODS = { "enter": "chooser", "enter:by-tag": "pinned" } as const
type LoginMethod = (typeof LOGIN_METHODS)[EntryAction]

/** Which sign-in a result came from, and the tag it selected, for the branches shared by both. */
type Entry = {
  op: AbortController
  tag: string
  action: EntryAction
  /** The tag's account, on the pinned path only. */
  l2Address?: string
  /** The L1 read found keys beyond the one pinned, on the pinned path only; unset when there was no read. */
  moreKeys?: boolean
}

type SignIn = { kind: "probe" } | { kind: "enter"; phone?: boolean } | Pinned
type Pinned = { kind: "pinned"; phone?: boolean } & Found
/** What the refusal card's retry re-runs: whichever action ran last, steered to the phone or not. */
type LastAction =
  | SignIn
  | { kind: "bound-grant" | "nameless"; result: Unclaimed; entry: Omit<Entry, "op"> }

/** What the flow calls out to over `platform`; tests stand in for any of them. */
export const signInIo = (
  platform: Pick<WalletPlatform, "passkey" | "telemetry" | "errors" | "identityMap" | "navigation">,
) => ({
  telemetry: () => platform.passkey.passkeyTelemetry,
  fire: (name: string, props?: Parameters<WalletPlatform["telemetry"]["event"]>[1]) =>
    platform.telemetry.event(name, props),
  fireOnboarding: (
    name: string,
    props?: Parameters<WalletPlatform["telemetry"]["onboardingEvent"]>[1],
  ) => platform.telemetry.onboardingEvent(name, props),
  landing: (page: string) => platform.telemetry.landing(page),
  report: (error: unknown, context: string) => platform.errors.report(error, context),
  enterWithPasskey,
  lookup: lookupPasskeyByTag,
  probeName: probeNameAvailability,
  diagnoseMiss,
  reservedNameHashes,
  boundNameGrantOwner,
  claimTag: ((...args) => claimTag(...args)) as typeof claimTag,
  collectKeys: collectOnboardingKeys,
  confirmTag,
  warm: (page: SignInPage) => page.chain.oxideTuple.read(),
  retired: (rpId: string) => platform.identityMap.retiredCandidates(rpId),
  leave: (path: string) => platform.navigation.leaveTo(path),
})

export type SignInIo = ReturnType<typeof signInIo>

/**
 * What the field learns of a tag: that the list shows it, or what L1 says of it and whether a tag
 * with no account names a reserved signup.
 */
type TagRead =
  | { kind: "listed" }
  | { kind: "read"; found: Awaited<ReturnType<SignInIo["lookup"]>>; reserved: boolean }

export interface SignInDeps {
  /** The session the screen opened under: its auth is the front's sign-in auth service. Its page
   *  holds Home's deposit sheet, which a restored registration's entry asks for. */
  session: SignInSession & { page: { depositSheet: Store<boolean> } }
  /** What a passkey sign-in takes of that session: its commit and hand-off. */
  signIn: PasskeySignIn
  /** The page's origin: a destination outside it is dropped. */
  origin: string
  /** The build's registration asks, which a claim the sign-in finishes is quoted under. */
  rules: AskRules
  /** A dev build: `/enter?mock=confirm` opens the confirm-tag modal with no passkey prompt. */
  dev?: boolean
  io?: Partial<SignInIo>
}

/** The screen's latest render: what the flow reads when it acts, not when it opened. */
export interface SignInInputs {
  navigate: Navigate
  params: URLSearchParams
  /** The destination router state carries. */
  nextRoute?: string
  gate: { gate: AttemptGate; cancel(): void }
}

export function openSignInFlow(deps: SignInDeps, latest: () => SignInInputs) {
  const { session } = deps
  const { platform, config } = session.page
  const io = { ...signInIo(platform), ...deps.io }
  const { auth, device } = session
  const { identityMap } = platform
  const passkeyMap = () => device.get().passkeyMap
  const keysOf = (credentialId: string) =>
    identityMap.walletKeysFor(passkeyMap(), config.rpId, credentialId)

  /** What the URL asks of the screen. */
  const route = () => {
    const { params, nextRoute } = latest()
    const handle = normalizeTag(params.get("handle") ?? "") ?? ""
    return {
      handle,
      // Router state normally, and the URL when this screen replaced its own document. Only a path
      // inside the wallet counts: as a URL the destination is anyone's to write.
      next: walletPath(nextRoute ?? params.get("next") ?? undefined, deps.origin),
      /** The passkey's own name, carried over a reload; it names a reservation but never fills the field. */
      named: params.get("named") ?? undefined,
      grantToken:
        handle && params.get("bound") === "1" ? session.signup.grantToken(handle) : undefined,
      // `strict=1`: a by-tag entry reloaded after switching accounts; only the URL's tag names the claim.
      strict: params.get("strict") === "1",
      // `?choose=1`: the user asked for a different passkey, so no cached key answers and Show
      // passkeys leads the screen; `avoid` names a credential whose row the screen hides (it just failed).
      chooser: params.get("choose") === "1",
      avoid: params.get("avoid") ?? undefined,
      // `pick` names a remembered row whose keys the screen opens with: the unlock pane's way to a key
      // this browser holds no record of.
      pick: params.get("pick") ?? undefined,
      // Dev-only `/enter?mock=confirm`: opens the confirm-tag modal with no passkey prompt.
      mock: deps.dev === true && params.get("mock") === "confirm",
    }
  }

  const state = memoryStore<SignInState>({
    shown: false,
    prepared: "pending",
    typed: "",
    resolving: false,
    slow: false,
    selectedTag: route().handle,
    confirming: route().mock,
    prompted: false,
    busy: false,
    retired: [],
  })
  const dispatch = (event: SignInEvent) => state.set(signInTransition(state.get(), event))
  const s = () => state.get()

  /** The running action: starting another aborts it, as do the user's cancel and leaving. */
  let op: AbortController | undefined
  /** The running action's passkey attempt, marked with why it ends before the action is aborted. */
  let attempt: PasskeyAttempt | undefined
  let last: LastAction = { kind: "probe" }
  /**
   * Whether every attempt from now on forces a fresh ceremony past the cache. `?choose=1` sets it
   * for the whole visit; asking for the chooser sets it from then on, so a retry after a refusal
   * still asks rather than resolving the cache and returning the user to the account they are leaving.
   */
  let chooseAll = false
  /** The arrival handle seeds the field once per arrival; Back returns to a blank field. */
  let seeded = false
  /** The tag the field reads once it holds: none while the field is empty or invalid. */
  const tagKey = memoryStore<string | undefined>(undefined)
  /** A listed tag the user asked to read anyway, until the field changes. */
  let unlisted: string | undefined
  /** The tag Login asked to read: a one-key account it resolves to signs in at once. */
  let submitted: string | undefined
  let preparing = new AbortController()
  let rowRead = new AbortController()
  /** A recovered-but-unnamed claim and its rebuilt account, threaded to the confirm step. */
  let claimed: { claim: EnteredClaim; account: ObsidionAccount; held: () => boolean } | undefined
  let runs = 0

  // This rollup's remembered rows, one per wallet; `avoid` hides the failed key's record first.
  const ownRows = () =>
    oneRowPerWallet(
      identityMap
        .candidates(passkeyMap(), config.rpId)
        .filter((c) => c.credentialId !== route().avoid),
      (c) => keysOf(c.credentialId)?.length ?? 1,
    )
  /** The accounts this browser remembers; earlier rollups' follow this rollup's, which win a duplicate. */
  const candidates = () => {
    const seen = new Set<string>()
    return [...ownRows(), ...s().retired].filter(
      (c) =>
        c.credentialId !== route().avoid && !seen.has(c.credentialId) && !!seen.add(c.credentialId),
    )
  }

  /** A failed login: `action_failed` for a consenting browser, and an identifier-free funnel count. */
  const failEntry = (action: EntryAction, code: FailureCode | null) => {
    if (code === null) return
    io.fire("action_failed", { action, code })
    io.fireOnboarding("login_failed", { method: LOGIN_METHODS[action], code })
  }
  const failByTag = (outcome: keyof typeof BY_TAG_FAILURE_CODES) =>
    failEntry("enter:by-tag", BY_TAG_FAILURE_CODES[outcome])
  const refuse = (refusal?: Refusal) => dispatch({ type: "refused", refusal })

  /** An action: a failure reaches the error report and both failure counts. */
  const run = async (fn: () => Promise<void>, action: EntryAction) => {
    const mine = ++runs
    dispatch({ type: "busy", on: true })
    try {
      await fn()
    } catch (e) {
      io.report(e, "enter")
      failEntry(action, failureCode(e))
    } finally {
      if (mine === runs) dispatch({ type: "busy", on: false })
    }
  }

  const startOp = (next?: PasskeyAttempt) => {
    attempt?.superseded()
    attempt = next
    op?.abort()
    op = new AbortController()
    return op
  }
  /** Ends whatever runs: the attempt, its operation, and the gate behind any open prompt. */
  const end = (cause: "userCancelled" | "superseded" | "unmounted") => {
    attempt?.[cause]()
    op?.abort()
    latest().gate.cancel()
  }
  const promptGate: AttemptGate = (options) => {
    dispatch({ type: "prompted" })
    return latest().gate.gate(options)
  }

  /** The credential ids the tag's credential list names: the passkeys whose authenticators store nothing. */
  const credentialsListed = async (tag: string, signal: AbortSignal) => {
    const tuple = await session.page.chain.oxideTuple.read(signal)
    const nameHash = composeWireNameHash(tag, requireTupleField(tuple, "ensDomain"))
    return credentialsListedUnder(session.page.recoveryLogs, nameHash, signal)
  }

  /**
   * Each tag's read, read afresh each time the field asks. A tag the list shows answers that it is
   * listed, and L1 reads nothing.
   */
  const tagReads = session.page.query<[string, boolean], TagRead>("signInTag", {
    load: async (tag, listed, signal) => {
      if (listed) return { kind: "listed" }
      const found = await io.lookup(tag, {
        page: session.page,
        resolveTag: resolveSignInTag,
        listed: (typed) => credentialsListed(typed, signal),
      })
      if (found.kind !== "notFound") return { kind: "read", found, reserved: false }
      const { status } = await io.probeName(session.page, tag)
      return {
        kind: "read",
        found,
        reserved: status === "reserved" || status === "blocked-reserved",
      }
    },
    stale: 0,
  })
  /** The tag Login asked for, read at once: Login stays off while L1 reads it. */
  const tagAnswer = lookup(
    tagKey,
    (tag) => {
      const shown = listed(tag)
      if (!shown) dispatch({ type: "resolving", on: true })
      return tagReads(tag, shown)
    },
    { delayMs: 0, lateMs: SLOW_READ_MS },
  )

  /** Ends the tag's read; nothing it answers is taken. */
  const dropResolve = () => {
    submitted = undefined
    tagKey.set(undefined)
    dispatch({ type: "resolving", on: false })
  }

  const claimRoute = (search: string, boundGrantOwner?: string) => {
    const { next } = route()
    latest().navigate(`/claim${search}`, {
      replace: true,
      ...(next || boundGrantOwner
        ? { state: { ...(next ? { next } : {}), ...(boundGrantOwner ? { boundGrantOwner } : {}) } }
        : {}),
    })
  }
  // Replace: onboarding panes must never be back targets once in the wallet (useBack pops history).
  // A stashed inbound paylink claims on Home (ClaimLinkModal), not back on /link's split layout.
  const intoWallet = () =>
    latest().navigate(peekClaimStash(platform.storage.tabStash) ? "/" : route().next ?? "/", {
      replace: true,
    })

  // The account changed while this screen was open, the page served another account before it, or
  // a commit on this page (e.g. a signed-out page entering an account this browser holds) left the
  // stores stale.
  const storesStale = () => pageReloads(session)

  /**
   * This screen again, for the account recovery just committed. The selected tag and the
   * destination come along, and `strict=1` when only that tag may name the claim; the chooser and
   * `pick` flags do not, so the reloaded document opens from the cached key instead of asking for
   * another passkey.
   */
  const enterAgain = (entry: { tag: string; strict: boolean; named?: string }) => {
    const carried = new URLSearchParams(latest().params)
    for (const flag of ["choose", "avoid", "pick", "next"]) carried.delete(flag)
    const set = (key: string, value?: string) =>
      value ? carried.set(key, value) : carried.delete(key)
    set("handle", entry.tag)
    set("strict", entry.strict ? "1" : undefined)
    set("named", entry.named)
    set("next", route().next)
    const query = carried.toString()
    return query ? `/enter?${query}` : "/enter"
  }

  /**
   * Recovery commits the account it found, which can leave record stores this document has already
   * loaded stale. There is no way to release them in place, so the document is replaced as soon as
   * that is known — before anything reads a record, and whether the attempt settled, was cancelled
   * or failed after the commit. True when the document is going.
   */
  const reloadIfSwitched = (entry: Pick<Entry, "tag" | "action">, named?: string): boolean => {
    if (!storesStale()) return false
    const hinted = entry.action === "enter:by-tag"
    void io.leave(enterAgain({ tag: entry.tag, strict: hinted || route().strict, named }))
    return true
  }

  // A name is required, not optional: an account without one has no route it can pay for, so it
  // never reaches the wallet at all. `ours` is the attempt's ownership: a cancel while the identity
  // is saved leaves the passkey hint unwritten and navigates nowhere.
  const finish = async (
    account: ObsidionAccount,
    entered: { handle: string; address: string },
    ours: () => boolean,
    method: LoginMethod = "chooser",
  ) => {
    if (!ours()) return
    await platform.session.saveIdentity(
      platform.session.handOff(session, account).page,
      { ...entered, claimedAt: session.page.now() },
      STAGE_NOTHING,
      ours,
    )
    if (!ours()) return
    io.fireOnboarding("login_succeeded", { method })
    intoWallet()
  }

  /**
   * The signup a reservation names, picked back up where the sign-in landed. With no account record
   * the sign-in derived the sign-up passkey's account alone, which a backup the first run added
   * would have changed, so the signup restarts after its passkey, where that backup can be brought
   * back before the claim. With a record, the claim server replays the claim and re-signs the same
   * terms, so the record derives the address any deposit already went to, and the wallet opens on
   * the deposit screen the way the signup would have. A claim that cannot be replayed leaves the
   * card whose way on is the signup itself. Past the commit, everything runs under the session the
   * sign-in's commit made current.
   */
  const resumeClaim = async (result: Unclaimed, tag: string, entry: Entry) => {
    const ours = () => !entry.op.signal.aborted && result.held()
    if (!result.recordTag) {
      if (!ours()) return
      io.fireOnboarding("login_succeeded", { method: LOGIN_METHODS[entry.action] })
      claimRoute(`/${tag}?resume=1&restart=1`)
      return
    }
    const address = result.account.getAddress().toString()
    const method = LOGIN_METHODS[entry.action]
    let outcome: Awaited<ReturnType<typeof claimTag>>
    try {
      if (!ours()) return
      const keys = await io.collectKeys(result.session, result.account)
      if (!ours()) return
      const wallet = valueOf(result.session.wallet)
      if (!wallet) throw new WalletError("wallet.notReady")
      outcome = await io.claimTag(deps.rules, result.session, tag, keys, config, wallet)
    } catch (e) {
      if (!ours()) return
      failEntry(entry.action, failureCode(e))
      return refuse(reservedCard(tag))
    }
    // A claim the server replayed for an attempt since cancelled or a session since replaced is
    // replayed again by the next sign-in; nothing of it is kept here.
    if (!ours()) return
    if (outcome.kind === "custody")
      return finish(result.account, { handle: tag, address }, ours, method)
    // The reservation is the tag the signup settled on; this browser just never saw it confirmed.
    const record = latestRegistration(
      loadedRegistrations(result.session.registrations),
      outcome.oxideAccount,
    )
    if (record) await result.session.confirmTag(record)
    if (!ours()) return
    const identity = { handle: tag, address, claimedAt: session.page.now(), pending: true }
    await platform.session.saveIdentity(
      platform.session.handOff(result.session, result.account).page,
      identity,
      STAGE_NOTHING,
      ours,
    )
    if (!ours()) return
    io.fireOnboarding("login_succeeded", { method })
    intoWallet()
  }

  /**
   * The registration the account record restored, entered the way its signup ends: into the wallet,
   * with Home's deposit asked for at the address the record's broadcast published. Nothing is
   * claimed or broadcast again. A ticket signup's link pays its deposit, so Home asks for none, as
   * its signup's entry does not; a stashed link claims on Home instead, and only Home shows the sheet.
   */
  const enterRestored = async (
    result: Unclaimed,
    record: PendingRegistrationRecord,
    entry: Entry,
  ) => {
    const ours = () => !entry.op.signal.aborted && result.held()
    const address = result.account.getAddress().toString()
    // Asked for before the identity swaps Home in, so the overlay never drops between the two, and
    // dropped again when the identity is not saved.
    const funding =
      !isTicketSignup(record.terms) &&
      !peekClaimStash(platform.storage.tabStash) &&
      (route().next ?? "/") === "/"
    if (funding) session.page.depositSheet.set(true)
    try {
      await platform.session.saveIdentity(
        platform.session.handOff(result.session, result.account).page,
        { handle: record.tag, address, claimedAt: session.page.now(), pending: true },
        STAGE_NOTHING,
        ours,
      )
    } catch (e) {
      if (funding) session.page.depositSheet.set(false)
      throw e
    }
    if (!ours()) {
      if (funding) session.page.depositSheet.set(false)
      return
    }
    io.fireOnboarding("login_succeeded", { method: LOGIN_METHODS[entry.action] })
    intoWallet()
  }

  /**
   * Account-service's claims for a nameless account: any claim continues that signup under the tag
   * naming it — the attempt's own, the name the passkey carries, or the one the user confirms.
   * False when it holds none, for the caller's usual outcome.
   */
  const resumeReservation = async (result: Unclaimed, entry: Entry): Promise<boolean> => {
    // In test mode a key has its own way on, so only a reservation the attempt or passkey names resumes.
    const mayConfirm = !config.accountServiceTestMode
    const ours = () => !entry.op.signal.aborted && result.held()
    let nameHashes: Awaited<ReturnType<typeof reservedNameHashes>>
    try {
      nameHashes = await io.reservedNameHashes(result.bootstrap, config, session.page.now)
    } catch (e) {
      if (!ours()) return true
      // The lookup is the way in, so its failure is the committed error with a retry.
      if (!mayConfirm) return false
      const { tag, action, l2Address } = entry
      last = { kind: "nameless", result, entry: { tag, action, l2Address } }
      refuse({ name: "error", words: copy.network, committed: true })
      throw e
    }
    if (!ours()) return true
    // The tag the account record names was this key's registration: once account-service's claim
    // records hold nothing for the key, that tag is claimed again.
    const { recordTag } = result
    if (nameHashes.length === 0 && !recordTag) return false
    // The attempt's own tag, the tag this browser remembers, then the name the passkey carries: each
    // names the reservation only where it hashes to one the ledger holds, so a tag that hashes to
    // none still yields to the next rather than burying it.
    const carried = result.userHandle ?? route().named
    const matched =
      (recordTag && reservedTagMatch(nameHashes, result.ensDomain, recordTag)) ||
      (entry.tag && reservedTagMatch(nameHashes, result.ensDomain, entry.tag)) ||
      (result.usertag && reservedTagMatch(nameHashes, result.ensDomain, result.usertag)) ||
      (carried && reservedTagMatch(nameHashes, result.ensDomain, carried)) ||
      (nameHashes.length === 0 ? recordTag : undefined) ||
      null
    if (matched) {
      await resumeClaim(result, matched, entry)
      return true
    }
    // A held reservation nothing named: the user types it, since the lookup names exactly one account.
    if (!mayConfirm) return false
    claimed = undefined
    const { ensDomain } = result
    dispatch({
      type: "confirm",
      reserved: { nameHashes, ensDomain, tag: entry.tag, result, action: entry.action },
    })
    return true
  }

  /**
   * The stashed link's signup this passkey's account was made for, picked back up on that link, where
   * the claim keeps its ticket.
   */
  const stashedSignupLink = (result: Unclaimed): string | undefined => {
    const fragment = peekClaimStash(platform.storage.tabStash)
    if (!fragment) return undefined
    try {
      const pending = loadTicketSignupAttempt(session, config.rpId, linkIdentity(fragment))
      if (!pending || isTicketSignupCreating(pending)) return undefined
      const address = result.account.getAddress().toString().toLowerCase()
      return pending.l2Address.toLowerCase() === address ? fragment : undefined
    } catch {
      return undefined
    }
  }

  /** A nameless account's way on: its link's signup, its reservation, else the signup it continues. */
  const settleNameless = async (result: Unclaimed, entry: Entry) => {
    const fragment = stashedSignupLink(result)
    if (fragment) return latest().navigate(`/link#${fragment}`, { replace: true })
    if (await resumeReservation(result, entry)) return
    refuse({ name: GRANTED_REGISTRATION })
  }

  /**
   * A plain-path miss (no local record to anchor against): if a tag is at hand — typed, from the
   * arrival, or the one this credential claimed on this browser — read the account on L1 and say
   * whether this passkey even belongs to it, with no second prompt. It never asserts divergence.
   * Returns true when it rendered a card, false to fall through to the generic no-wallet card.
   */
  const diagnosedMiss = async (
    result: Extract<EnterResult, { reason: "unknown" }>,
    entry: Entry,
    ours: () => boolean,
  ): Promise<boolean> => {
    const tag =
      entry.tag ||
      (result.credentialId
        ? identityMap.usertagFor(passkeyMap(), config.rpId, result.credentialId)
        : undefined)
    if (!tag || !result.credentialId || !result.pubkey) return false
    const evidence = {
      credentialId: result.credentialId,
      pubkey: result.pubkey,
      addresses: result.addresses ?? [],
    }
    const diagnosis = await bestEffort("unknown", io.diagnoseMiss(evidence, tag, session.page))
    if (!ours() || !diagnosis) return false
    const card = missDiagnosisCard(diagnosis, tag)
    if (!card) return false
    failEntry(entry.action, BY_TAG_FAILURE_CODES[diagnosis])
    const mac = diagnosis === "NOT_REPRODUCED_HERE" ? macHelpFor(platform, result.observed) : {}
    refuse({ ...card, ...mac })
    return true
  }

  /** The branches every sign-in result takes, whichever prompt produced it. */
  const settle = async (result: EnterResult, entry: Entry) => {
    // A recovery commits and reloads to shed record stores this document already read stale; the
    // name it found rides that reload (the tag it entered, or a reserved recovery's passkey name),
    // so the re-entry (recovered from the cache, which carries no name) still names the claim.
    const named = result.entered
      ? result.handle === entry.tag
        ? undefined
        : result.handle
      : result.reason === "unclaimed"
      ? result.userHandle
      : undefined
    if (reloadIfSwitched(entry, named)) return
    const ours = () => !entry.op.signal.aborted
    // An entry is committed by the time it is reported; the identity save and the move into the
    // wallet are still the attempt's, and stop at its cancel or when its session was replaced.
    if (result.entered) {
      const { account, handle, address } = result
      const held = () => ours() && result.held()
      return finish(account, { handle, address }, held, LOGIN_METHODS[entry.action])
    }
    if (!ours()) return
    if (result.reason === "unknown") {
      const { l2Address } = entry
      if (l2Address !== undefined) {
        const miss = pinnedMiss(platform, result, { ...entry, l2Address })
        failEntry(entry.action, miss.code)
        return refuse(miss.refusal)
      }
      // A cancel during the diagnosis ends here: neither card is the cancelled attempt's to show.
      const diagnosed = await diagnosedMiss(result, entry, ours)
      if (diagnosed || !ours()) return
      // An incomplete catalog proves no account absent: a retry, never "no wallet".
      if (result.catalogIncomplete) {
        failEntry(entry.action, "unknown")
        return refuse({ name: "error", words: copy.network })
      }
      const e = new WalletError("passkey.noWallet")
      failEntry(entry.action, failureCode(e))
      return refuse(refusalOf(platform, e, macHelpFor(platform, result.observed, true)))
    }
    if (result.reason === "confirm") {
      claimed = { claim: result.claim, account: result.account, held: result.held }
      return dispatch({ type: "confirm" })
    }
    if (result.reason !== "unclaimed") return
    if (result.restored) return enterRestored(result, result.restored, entry)
    // A bound grant resumes only with the passkey that first used it.
    const { grantToken } = route()
    if (grantToken && !config.accountServiceTestMode) {
      const nameHash = composeWireNameHash(entry.tag, result.ensDomain)
      let owner: boolean
      try {
        owner = await io.boundNameGrantOwner(nameHash, grantToken, result.bootstrap, config)
      } catch (e) {
        if (!ours()) return
        last = { kind: "bound-grant", result, entry: { tag: entry.tag, action: entry.action } }
        failEntry(entry.action, failureCode(e))
        return refuse({ name: "error", words: copy.network })
      }
      if (!ours()) return
      if (owner) return claimRoute(`/${entry.tag}?resume=1`, entry.tag)
      return refuse({ name: DIFFERENT_PASSKEY, words: fmt(copy.grantMismatch, { tag: entry.tag }) })
    }
    // A recovered account with no name has nothing to open — every route that moves money sits
    // behind a registered name — so the way on is always the signup.
    await settleNameless(result, entry)
  }

  /**
   * One sign-in. The arrival probe tries the ceremony-free sources only: a cached key enters with no
   * screen and no prompt, and anything that needs a prompt shows the screen. `enter` is the
   * browser's own chooser and `pinned` the passkey a row or the field named; both open on a tap, so
   * neither restores the cache, and `phone` steers the prompt to the phone. A failure is sorted by
   * where it landed: a switched account reloads, a cancelled attempt shows nothing, and the rest
   * show their card, or, for a probe's read that failed before anything was asked, the screen.
   */
  const signIn = (action: SignIn) => {
    const begun = io.telemetry().begin({ ceremony: "sign_in", flow: "enter" })
    const current = startOp(begun)
    last = action
    const pinned = action.kind === "pinned" ? action : undefined
    const { handle, grantToken, strict } = route()
    const tag = pinned?.tag ?? (action.kind === "probe" ? handle : s().selectedTag)
    const analytics: EntryAction = pinned ? "enter:by-tag" : "enter"
    dispatch({ type: "running", tag: pinned?.tag })
    void run(async () => {
      let result: EnterResult
      try {
        const wallet = valueOf(session.wallet)
        const contractService = valueOf(session.contractService)
        if (!wallet || !contractService) throw new WalletError("wallet.notReady")
        const options = pinned
          ? { hints: pinned.hints, restoreCache: false }
          : action.kind === "probe"
          ? {
              strictTag: strict,
              cacheOnly: true,
              ...(route().named ? { named: route().named } : {}),
            }
          : { strictTag: strict, chooser: chooseAll || route().chooser, restoreCache: false }
        result = await begun.run(
          (scope) =>
            io.enterWithPasskey(wallet, session.page, tag || undefined, {
              signIn: deps.signIn,
              contractService,
              ...(grantToken ? { grantToken } : {}),
              gate: promptGate,
              ...options,
              ...(action.kind !== "probe" && action.phone ? { phone: true } : {}),
              signal: current.signal,
              own: scope,
            }),
          enterOutcome(pinned?.l2Address),
        )
      } catch (e) {
        // A commit that switched accounts stands even when what followed was cancelled or failed;
        // the document with the old stores must go before anything else is shown.
        if (reloadIfSwitched({ tag, action: analytics })) return
        // Ended by the user's cancel or by unmount: whoever ended it navigated, or must not.
        if (current.signal.aborted || isGateCancelled(e)) return
        const failed = classifyEntryFailure(platform, e, action.kind, tag)
        if (failed.code !== undefined) failEntry(analytics, failed.code)
        if (!failed.refusal) return showScreen(true)
        if (failed.refusal.probeCommitted) last = { kind: "probe" }
        refuse(failed.refusal)
        if (failed.reported) throw e
        return
      }
      if (!result.entered && result.reason === "ceremony-required") {
        if (!current.signal.aborted) showScreen(false)
        return
      }
      const { l2Address, moreKeys } = pinned ?? {}
      await settle(result, { op: current, tag, action: analytics, l2Address, moreKeys })
    }, analytics)
  }

  /**
   * Prepare the screen's ceremony actions: the manifest, and the one cache proof, so nothing slow
   * sits between a tap and its prompt. What completes here never opens a prompt by itself.
   */
  const prepare = () => {
    preparing.abort()
    preparing = new AbortController()
    const { signal } = preparing
    dispatch({ type: "prepared", prepared: "pending" })
    const landed = (prepared: SignInState["prepared"]) =>
      !signal.aborted && dispatch({ type: "prepared", prepared })
    void io
      .warm(session.page)
      .then(() => auth.recoverFromCache())
      .then(
        () => landed("ready"),
        () => landed("failed"),
      )
  }

  /**
   * What the tag's read answers, on the field. The lookup drops the answer of a tag the field has
   * left, so an older read can neither repopulate the field after an edit nor overwrite a newer
   * notice; nothing here starts a prompt, and nothing here touches the sign-in operation.
   */
  const land = (answer: LookupState<string, TagRead>) => {
    const tag = answer.key
    if (tag === undefined) return
    if (answer.status === "waiting") {
      if (answer.late && s().resolving) dispatch({ type: "slow" })
      return
    }
    if (answer.status === "failed") {
      failByTag("lookupFailed")
      return dispatch({ type: "field", notice: { kind: "lookupFailed", tag } })
    }
    if (answer.status !== "answered") return
    if (answer.value.kind === "listed")
      return dispatch({ type: "field", notice: { kind: "listed", tag } })
    const { found, reserved } = answer.value
    if (found.kind === "resolved") {
      const resolved: AccountFound = {
        tag,
        l2Address: found.l2Address,
        hints: { account: found.account, l2Address: found.l2Address, keys: found.keys },
        moreKeys: found.moreKeys,
      }
      return settleFound({ ...resolved, keys: keyOptions(platform, passkeyMap(), resolved) })
    }
    // No account holds the tag yet, but its credential list names passkeys that store nothing: Login
    // asks those, and the recovery entries their sign-up wrote take it from there.
    if (found.kind === "notFound" && found.listed) {
      return settleFound({ tag, hints: { credentialIds: found.listed } })
    }
    failByTag(found.kind === "inconclusive" ? "INCONCLUSIVE" : found.kind)
    if (found.kind !== "notFound")
      return dispatch({ type: "field", notice: { kind: found.kind, tag } })
    // No account on the network yet: a reserved name is one whose signup still waits for its
    // deposit, and its way in is the passkey it was reserved with.
    dispatch({ type: "field", notice: { kind: reserved ? "reserved" : "notFound", tag } })
  }

  /**
   * A found tag on the field. The tag Login asked for signs in at once when it names one passkey;
   * more than one show as cards in place of Login.
   */
  const settleFound = (found: Found) => {
    dispatch({ type: "field", found })
    if (submitted === found.tag && !found.keys) pinFound(found)
  }

  /** A tag the list shows is that row's sign-in: L1 never reads it, unless the user asks. */
  const listed = (tag: string) => tag !== unlisted && candidates().some((c) => c.usertag === tag)

  /** Read `tag` now, as Login's. A listed tag names its row. */
  const resolve = (tag: string) => {
    submitted = tag
    tagKey.set(tag)
    tagAnswer.retry()
  }

  /**
   * Show the sign-in screen. `warm` runs the preparation the arrival probe would have done (the
   * chooser skips the probe; a failed probe left the manifest unread). The arrival handle seeds the
   * field the first time the screen shows, whichever way it did; Back never reseeds it. The
   * accounts this browser remembers on earlier rollups are read as it shows.
   */
  const showScreen = (warm: boolean) => {
    dispatch({ type: "shown" })
    if (warm) prepare()
    else dispatch({ type: "prepared", prepared: "ready" })
    void bestEffort("unknown", io.retired(config.rpId)).then(
      (rows) => rows && dispatch({ type: "retired", rows }),
    )
    const { handle } = route()
    if (seeded || !handle) return
    seeded = true
    dispatch({ type: "typed", typed: handle })
  }

  /**
   * The selected remembered row's keys, shown in place of Login. Records this browser holds name them
   * at once; a key it holds none for is found by reading the row's tag, so its option pins the tag's
   * account. Only the latest read lands.
   */
  const openRow = (account: RememberedAccount, keys: WalletKey<SignInKey>[]) => {
    closeRow()
    const { signal } = rowRead
    const row = { tag: account.usertag, l2Address: account.l2Address }
    const recorded = keys.flatMap((k) => (k.record ? [k.record] : []))
    if (recorded.length === keys.length) {
      const options = (platform.passkey.keyChoices(recorded) ?? []).map((c) => ({
        ...c,
        target: recordTarget(row, c.credentialId),
      }))
      return dispatch({ type: "row", row: { account, options } })
    }
    const failed = () =>
      !signal.aborted && dispatch({ type: "row", row: { account, options: [], failed: true } })
    dispatch({ type: "row", row: { account, options: [], reading: true } })
    void io
      .lookup(account.usertag, { page: session.page, resolveTag: resolveSignInTag })
      .then((found) => {
        if (signal.aborted) return
        if (found.kind !== "resolved") return failed()
        const hints = { account: found.account, l2Address: found.l2Address, keys: found.keys }
        const target = { ...row, l2Address: found.l2Address, hints, moreKeys: found.moreKeys }
        const options = keyOptions(platform, passkeyMap(), target, recorded)
        if (!options) return failed()
        dispatch({ type: "row", row: { account, options } })
      }, failed)
  }
  const closeRow = () => {
    rowRead.abort()
    rowRead = new AbortController()
    dispatch({ type: "row" })
  }

  /** Once the wallet is ready: the chooser and `pick` show the screen; anything else probes. */
  const arrive = async (signal: AbortSignal) => {
    await session.wallet.ready(signal)

    await session.contractService.ready(signal)
    const { chooser, pick } = route()
    if (!chooser && !pick) return signIn({ kind: "probe" })
    showScreen(true)
    // The picked record's wallet, as the row the screen shows for it.
    const picked = pick
      ? identityMap.candidates(passkeyMap(), config.rpId).find((c) => c.credentialId === pick)
      : undefined
    const address = picked?.l2Address.toLowerCase()
    const row = ownRows().find((c) => c.l2Address.toLowerCase() === address)
    const keys = row && keysOf(row.credentialId)
    if (row && keys && keys.length > 1) openRow(row, keys)
  }

  const submitReady = () => {
    const { found, typed } = s()
    return found !== undefined && found.tag === normalizeTag(typed)
  }
  /** A pinned sign-in from a resolved tag, counted as the lookup it resolved. */
  const pinFound = (target: Found) => {
    dropResolve()
    io.fire("passkey_by_tag_lookup_resolved", { more_keys: s().found?.moreKeys ?? false })
    signIn({ kind: "pinned", ...target })
  }

  return {
    state: state.readonly,
    submitReady,
    /** The rows the screen lists, and those whose wallet holds more than one key. */
    remembered() {
      const rows = candidates()
      const keyed = rows.filter((c) => (keysOf(c.credentialId)?.length ?? 0) > 1)
      return { candidates: rows, keyed: new Set(keyed.map((c) => c.credentialId)) }
    },
    /**
     * Whether the card's retry may run what ran last. Where that could only end the same way, the
     * screen is where the user tries again instead; a phone attempt that offered nothing may still
     * reach it.
     */
    retryable(refusal: Refusal) {
      const phoneOffered =
        (last.kind === "enter" || last.kind === "pinned") &&
        last.phone === true &&
        (cardKey(refusal) === PASSKEY_NOT_OFFERED || cardKey(refusal) === PASSKEY_NOT_ON_DEVICE)
      return (
        !!(refusal.probeCommitted || refusal.committed) ||
        !NO_RETRY.has(cardKey(refusal)) ||
        phoneOffered
      )
    },
    start(signal: AbortSignal) {
      const offAnswer = tagAnswer.subscribe(() => land(tagAnswer.get()))
      signal.addEventListener("abort", () => {
        // Leaving ends the attempt behind any open prompt too: the gate's attempt is what the
        // ceremony and every write behind it run under. A replayed start seeds again.
        end("unmounted")
        dropResolve()
        offAnswer()
        seeded = false
      })
      io.landing("login")
      if (platform.telemetry.firstInTab("login_opened")) io.fireOnboarding("login_opened")
      if (!route().mock) void bestEffort("unknown", arrive(signal))
    },
    prepare,
    // Typing reads nothing: the tag is read when Login is pressed. An edit drops any read in flight
    // and what the last one said, so Login is live again.
    tagChanged(value: string) {
      dropResolve()
      unlisted = undefined
      dispatch({ type: "typed", typed: value })
      // Typing a tag leaves the selected row: one account's keys show at a time.
      closeRow()
    },
    /** A remembered tag's way in with a passkey its row does not hold: read like any other tag. */
    differentPasskey() {
      const { notice } = s()
      if (notice?.kind !== "listed") return
      dispatch({ type: "field" })
      unlisted = notice.tag
      resolve(notice.tag)
    },
    // The screen's ways in. Each ends the resolve first: nothing it answers may land on a screen
    // that has moved on.
    showPasskeys() {
      dropResolve()
      chooseAll = true
      signIn({ kind: "enter" })
    },
    chooseAccount(account: RememberedAccount) {
      dropResolve()
      const keys = keysOf(account.credentialId)
      if (keys && keys.length > 1) {
        if (s().row?.account.credentialId === account.credentialId) return closeRow()
        // The selected row's keys take Login's place, so the tag field steps aside.
        dispatch({ type: "typed", typed: "" })
        return openRow(account, keys)
      }
      closeRow()
      const { usertag: tag, l2Address, credentialId } = account
      signIn({ kind: "pinned", tag, l2Address, hints: { credentialId } })
    },
    chooseRowKey(credentialId: string) {
      const option = s().row?.options.find((o) => o.credentialId === credentialId)
      if (!option) return
      dropResolve()
      signIn({ kind: "pinned", ...option.target })
    },
    rowAgain() {
      const { row } = s()
      const keys = row && keysOf(row.account.credentialId)
      if (row && keys && keys.length > 1) openRow(row.account, keys)
    },
    // Reads the typed tag, then signs in to the account it names. A tag already read signs in at
    // once; one whose read said why it cannot waits for an edit. A refused read is asked again, and
    // the notice's Try again comes here too.
    login() {
      const { found, typed, notice, resolving } = s()
      const tag = normalizeTag(typed)
      if (!tag || resolving) return
      if (submitReady() && found) return found.keys ? undefined : pinFound(found)
      if (notice?.tag === tag && notice.kind !== "lookupFailed") return
      resolve(tag)
    },
    chooseTagKey(credentialId: string) {
      const option = submitReady()
        ? s().found?.keys?.find((o) => o.credentialId === credentialId)
        : undefined
      if (option) pinFound(option.target)
    },
    rerun() {
      const ran = last
      if (!("result" in ran)) return signIn(ran)
      // A committed account's way on again, with no passkey prompt.
      const { kind, result, entry } = ran
      const current = startOp()
      dispatch({ type: "running" })
      const again = kind === "nameless" ? settleNameless : settle
      void run(() => again(result, { ...entry, op: current }), entry.action)
    },
    /** The way on from a miss that may be this Mac's own copy: what ran last, steered to the phone. */
    usePhone() {
      dropResolve()
      signIn(last.kind === "pinned" ? { ...last, phone: true } : { kind: "enter", phone: true })
    },
    confirm(typedTag: string) {
      dispatch({ type: "confirmError" })
      const { reserved } = s()
      if (reserved) {
        const matched = reservedTagMatch(reserved.nameHashes, reserved.ensDomain, typedTag)
        if (!matched)
          return dispatch({ type: "confirmError", error: { kind: "notReserved", tag: typedTag } })
        const { result, action } = reserved
        dispatch({ type: "confirmed" })
        const current = op ?? startOp()
        void run(() => resumeClaim(result, matched, { op: current, tag: matched, action }), action)
        return
      }
      const adopted = claimed
      let entered: ReturnType<typeof confirmTag>
      try {
        if (!adopted) throw new WalletError("invariant", "confirm without a claim")
        entered = io.confirmTag(adopted.claim, typedTag)
      } catch (error) {
        return dispatch({ type: "confirmError", error: { kind: "unmatched", error } })
      }
      const current = op
      const held = () => !current?.signal.aborted && adopted.held()
      void finish(adopted.account, entered, held).catch(() =>
        dispatch({ type: "confirmError", error: { kind: "finishFailed" } }),
      )
    },
    // The user's cancel ends the attempt wherever it is — on the screen, past its prompt, or in the
    // writes that follow. A visitor who came from a link goes back to it; otherwise back where the
    // sign-in was opened from.
    cancel() {
      end("userCancelled")
      dropResolve()
      const stashed = peekClaimStash(platform.storage.tabStash)
      const { next } = route()
      if (stashed) latest().navigate(`/link#${stashed}`, { replace: true })
      else if (next) latest().navigate(next, { replace: true })
      else claimRoute("")
    },
    /** The same for a committed account whose signup may hold a tag, where the signup picks it back up. */
    continueSignup() {
      end("userCancelled")
      claimRoute("?resume=1")
    },
    /** The signup a reservation card names, picked back up. */
    resume: (tag?: string) => claimRoute(tag ? `/${tag}?resume=1` : "?resume=1"),
    // Back to the screen with a blank field, naming the URL's tag again; whatever was running ends
    // first. A screen that has not shown yet still takes the arrival seed.
    back() {
      end("superseded")
      dropResolve()
      closeRow()
      dispatch({ type: "back", tag: route().handle })
      showScreen(true)
    },
  }
}
