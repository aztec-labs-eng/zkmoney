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

export const SLOW_READ_MS = 500

const LOGIN_METHODS = { "enter": "chooser", "enter:by-tag": "pinned" } as const
type LoginMethod = (typeof LOGIN_METHODS)[EntryAction]

type Entry = {
  op: AbortController
  tag: string
  action: EntryAction
  l2Address?: string
  moreKeys?: boolean
}

type SignIn = { kind: "probe" } | { kind: "enter"; phone?: boolean } | Pinned
type Pinned = { kind: "pinned"; phone?: boolean } & Found
type LastAction =
  | SignIn
  | { kind: "bound-grant" | "nameless"; result: Unclaimed; entry: Omit<Entry, "op"> }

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

type TagRead =
  | { kind: "listed" }
  | { kind: "read"; found: Awaited<ReturnType<SignInIo["lookup"]>>; reserved: boolean }

export interface SignInDeps {
  session: SignInSession & { page: { depositSheet: Store<boolean> } }
  signIn: PasskeySignIn
  origin: string
  rules: AskRules
  dev?: boolean
  io?: Partial<SignInIo>
}

export interface SignInInputs {
  navigate: Navigate
  params: URLSearchParams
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

  const route = () => {
    const { params, nextRoute } = latest()
    const handle = normalizeTag(params.get("handle") ?? "") ?? ""
    return {
      handle,
      next: walletPath(nextRoute ?? params.get("next") ?? undefined, deps.origin),
      named: params.get("named") ?? undefined,
      grantToken:
        handle && params.get("bound") === "1" ? session.signup.grantToken(handle) : undefined,
      strict: params.get("strict") === "1",
      chooser: params.get("choose") === "1",
      avoid: params.get("avoid") ?? undefined,
      pick: params.get("pick") ?? undefined,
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

  let op: AbortController | undefined
  let attempt: PasskeyAttempt | undefined
  let last: LastAction = { kind: "probe" }
  let chooseAll = false
  let seeded = false
  const tagKey = memoryStore<string | undefined>(undefined)
  let unlisted: string | undefined
  let submitted: string | undefined
  let preparing = new AbortController()
  let rowRead = new AbortController()
  let claimed: { claim: EnteredClaim; account: ObsidionAccount; held: () => boolean } | undefined
  let runs = 0

  const ownRows = () =>
    oneRowPerWallet(
      identityMap
        .candidates(passkeyMap(), config.rpId)
        .filter((c) => c.credentialId !== route().avoid),
      (c) => keysOf(c.credentialId)?.length ?? 1,
    )
  const candidates = () => {
    const seen = new Set<string>()
    return [...ownRows(), ...s().retired].filter(
      (c) =>
        c.credentialId !== route().avoid && !seen.has(c.credentialId) && !!seen.add(c.credentialId),
    )
  }

  const failEntry = (action: EntryAction, code: FailureCode | null) => {
    if (code === null) return
    io.fire("action_failed", { action, code })
    io.fireOnboarding("login_failed", { method: LOGIN_METHODS[action], code })
  }
  const failByTag = (outcome: keyof typeof BY_TAG_FAILURE_CODES) =>
    failEntry("enter:by-tag", BY_TAG_FAILURE_CODES[outcome])
  const refuse = (refusal?: Refusal) => dispatch({ type: "refused", refusal })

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
  const end = (cause: "userCancelled" | "superseded" | "unmounted") => {
    attempt?.[cause]()
    op?.abort()
    latest().gate.cancel()
  }
  const promptGate: AttemptGate = (options) => {
    dispatch({ type: "prompted" })
    return latest().gate.gate(options)
  }

  const credentialsListed = async (tag: string, signal: AbortSignal) => {
    const tuple = await session.page.chain.oxideTuple.read(signal)
    const nameHash = composeWireNameHash(tag, requireTupleField(tuple, "ensDomain"))
    return credentialsListedUnder(session.page.recoveryLogs, nameHash, signal)
  }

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
  const tagAnswer = lookup(
    tagKey,
    (tag) => {
      const shown = listed(tag)
      if (!shown) dispatch({ type: "resolving", on: true })
      return tagReads(tag, shown)
    },
    { delayMs: 0, lateMs: SLOW_READ_MS },
  )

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
  const intoWallet = () =>
    latest().navigate(peekClaimStash(platform.storage.tabStash) ? "/" : route().next ?? "/", {
      replace: true,
    })

  const storesStale = () => pageReloads(session)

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

  const reloadIfSwitched = (entry: Pick<Entry, "tag" | "action">, named?: string): boolean => {
    if (!storesStale()) return false
    const hinted = entry.action === "enter:by-tag"
    void io.leave(enterAgain({ tag: entry.tag, strict: hinted || route().strict, named }))
    return true
  }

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
    if (!ours()) return
    if (outcome.kind === "custody")
      return finish(result.account, { handle: tag, address }, ours, method)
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

  const enterRestored = async (
    result: Unclaimed,
    record: PendingRegistrationRecord,
    entry: Entry,
  ) => {
    const ours = () => !entry.op.signal.aborted && result.held()
    const address = result.account.getAddress().toString()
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

  const resumeReservation = async (result: Unclaimed, entry: Entry): Promise<boolean> => {
    const mayConfirm = !config.accountServiceTestMode
    const ours = () => !entry.op.signal.aborted && result.held()
    let nameHashes: Awaited<ReturnType<typeof reservedNameHashes>>
    try {
      nameHashes = await io.reservedNameHashes(result.bootstrap, config, session.page.now)
    } catch (e) {
      if (!ours()) return true
      if (!mayConfirm) return false
      const { tag, action, l2Address } = entry
      last = { kind: "nameless", result, entry: { tag, action, l2Address } }
      refuse({ name: "error", words: copy.network, committed: true })
      throw e
    }
    if (!ours()) return true
    const { recordTag } = result
    if (nameHashes.length === 0 && !recordTag) return false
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
    if (!mayConfirm) return false
    claimed = undefined
    const { ensDomain } = result
    dispatch({
      type: "confirm",
      reserved: { nameHashes, ensDomain, tag: entry.tag, result, action: entry.action },
    })
    return true
  }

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

  const settleNameless = async (result: Unclaimed, entry: Entry) => {
    const fragment = stashedSignupLink(result)
    if (fragment) return latest().navigate(`/link#${fragment}`, { replace: true })
    if (await resumeReservation(result, entry)) return
    refuse({ name: GRANTED_REGISTRATION })
  }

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

  const settle = async (result: EnterResult, entry: Entry) => {
    const named = result.entered
      ? result.handle === entry.tag
        ? undefined
        : result.handle
      : result.reason === "unclaimed"
      ? result.userHandle
      : undefined
    if (reloadIfSwitched(entry, named)) return
    const ours = () => !entry.op.signal.aborted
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
      const diagnosed = await diagnosedMiss(result, entry, ours)
      if (diagnosed || !ours()) return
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
    await settleNameless(result, entry)
  }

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
        if (reloadIfSwitched({ tag, action: analytics })) return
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
    if (found.kind === "notFound" && found.listed) {
      return settleFound({ tag, hints: { credentialIds: found.listed } })
    }
    failByTag(found.kind === "inconclusive" ? "INCONCLUSIVE" : found.kind)
    if (found.kind !== "notFound")
      return dispatch({ type: "field", notice: { kind: found.kind, tag } })
    dispatch({ type: "field", notice: { kind: reserved ? "reserved" : "notFound", tag } })
  }

  const settleFound = (found: Found) => {
    dispatch({ type: "field", found })
    if (submitted === found.tag && !found.keys) pinFound(found)
  }

  const listed = (tag: string) => tag !== unlisted && candidates().some((c) => c.usertag === tag)

  const resolve = (tag: string) => {
    submitted = tag
    tagKey.set(tag)
    tagAnswer.retry()
  }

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

  const arrive = async (signal: AbortSignal) => {
    await session.wallet.ready(signal)

    await session.contractService.ready(signal)
    const { chooser, pick } = route()
    if (!chooser && !pick) return signIn({ kind: "probe" })
    showScreen(true)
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
  const pinFound = (target: Found) => {
    dropResolve()
    io.fire("passkey_by_tag_lookup_resolved", { more_keys: s().found?.moreKeys ?? false })
    signIn({ kind: "pinned", ...target })
  }

  return {
    state: state.readonly,
    submitReady,
    remembered() {
      const rows = candidates()
      const keyed = rows.filter((c) => (keysOf(c.credentialId)?.length ?? 0) > 1)
      return { candidates: rows, keyed: new Set(keyed.map((c) => c.credentialId)) }
    },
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
    tagChanged(value: string) {
      dropResolve()
      unlisted = undefined
      dispatch({ type: "typed", typed: value })
      closeRow()
    },
    differentPasskey() {
      const { notice } = s()
      if (notice?.kind !== "listed") return
      dispatch({ type: "field" })
      unlisted = notice.tag
      resolve(notice.tag)
    },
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
      const { kind, result, entry } = ran
      const current = startOp()
      dispatch({ type: "running" })
      const again = kind === "nameless" ? settleNameless : settle
      void run(() => again(result, { ...entry, op: current }), entry.action)
    },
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
    cancel() {
      end("userCancelled")
      dropResolve()
      const stashed = peekClaimStash(platform.storage.tabStash)
      const { next } = route()
      if (stashed) latest().navigate(`/link#${stashed}`, { replace: true })
      else if (next) latest().navigate(next, { replace: true })
      else claimRoute("")
    },
    continueSignup() {
      end("userCancelled")
      claimRoute("?resume=1")
    },
    resume: (tag?: string) => claimRoute(tag ? `/${tag}?resume=1` : "?resume=1"),
    back() {
      end("superseded")
      dropResolve()
      closeRow()
      dispatch({ type: "back", tag: route().handle })
      showScreen(true)
    },
  }
}
