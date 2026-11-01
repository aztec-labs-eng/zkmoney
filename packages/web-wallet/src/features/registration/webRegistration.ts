/**
 * Web glue for the optimistic-registration machine: the durable pending store over wallet
 * storage, the credential-free boot detection tick, the foreground poll loop that keeps
 * ticking while a record is open, the presentation gate that keeps an unconfirmed tag rendering as
 * claiming-in-progress until a confirmation write settles the identity, and the one-shot notice a
 * lost name owes the user. Detection needs no PXE, no unlock, and no credential — a read-only
 * account-service client plus public RPC.
 */
import { useSyncExternalStore } from "react"
import {
  NameClaimStore,
  currentRegistration,
  latestFailedRegistration,
  latestRegistration,
  loadRecords,
  matchWireNameHash,
  createOxideL1Reader,
  createRegistrationDepositReader,
  isRegistrationEscalated,
  isTerminalRegistrationPhase,
  deploymentSipaRoute,
  registrationAt,
  registrationUiState,
  resumeOxideRegistration,
  useStore,
  type NameClaimRecord,
  type OxideResume,
  type OxideResumeDeps,
  type PendingRegistrationRecord,
  type RegistrationClose,
  type RegistrationScheduleAnswer,
  type RegistrationStore,
  type ResumeOptions,
} from "@obsidion/front-core"
import { OxideSipaIntent, readNameClaimLog } from "@obsidion/sdk"
import { scheduleSource, signedSchedule } from "./registrationTerms"
import type { Address, Hex, PublicClient } from "viem"

import {
  getOxideTuple,
  l1PublicClient,
  oxideEnvFor,
  requireTupleField,
} from "../../config/oxideTuple"
import { WalletError, bestEffort } from "@obsidion/core/errors"
import { getConfig, type WebWalletConfig } from "../../config/env"
import { fireOnboardingEvent } from "../../lib/analytics"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { pageDatabase } from "../../platform/storage/deviceKeys"
import { session, useSession } from "../../session/session"
import { rememberUsertag } from "../../platform/auth/WebPasskeyIdentityMap"
import { getActiveCredentialId } from "../../platform/storage/activeStorage"
import {
  loadWalletIdentity,
  stageIdentityCleared,
  type WalletIdentity,
} from "../../session/account"
import { clearNameGrant } from "./nameGrant"

/**
 * The session's registrations. A session is handed out once they have loaded, so an unloaded
 * view is a read made too early.
 */
export function loadedRegistrations(): readonly PendingRegistrationRecord[] {
  const { records, loaded, failed } = session().registrations.view.get()
  if (!loaded && !failed) throw new WalletError("wallet.notReady", "registrations not loaded")
  return records
}

/**
 * The registrations a funds path routes on: records that cannot be read are unknown, never none,
 * so the path holds.
 */
export function knownRegistrations(): readonly PendingRegistrationRecord[] {
  if (session().registrations.view.get().failed)
    throw new WalletError("wallet.notReady", "registrations could not be read")
  return loadedRegistrations()
}

/**
 * The pending registration behind a rail-tracked SIPA, if this deposit funds a name claim. The
 * deposit rail's exit surface routes on this: a registration SIPA's create2 binds the registration
 * intent (registration implementation, non-resweepable), so only the registration sweep can ever
 * move it — the plain deposit sweep fails its address parity check by construction.
 */
export function registrationRecordForSipa(sipaAddress: string): PendingRegistrationRecord | null {
  return registrationAt(knownRegistrations(), sipaAddress)
}

/**
 * The schedule a registration SIPA's sweep is priced against, for the SIPA deposit lane. Only the
 * amounts the claim was signed on count, and only while they still name the fee the address
 * committed to, since one priced otherwise cannot register that address.
 *
 * Undefined for an address this wallet never registered, which the lane classifies as a plain
 * deposit. Unsweepable for a closed record, and for a live one whose terms moved off the committed
 * fee: neither can be registered at the fee its address commits to, so recovery is the only exit
 * left. Null only while a live record's terms are simply missing — the floor is this wallet's to
 * know, so the lane holds rather than classifying against a floor it does not have.
 */
export function registrationScheduleForSipa(sipaAddress: string): RegistrationScheduleAnswer {
  const record = registrationRecordForSipa(sipaAddress)
  if (!record) return undefined
  if (isTerminalRegistrationPhase(record.phase)) return "unsweepable"
  const amounts = signedSchedule(record.terms)
  if (!amounts) return null
  if (amounts.fee !== BigInt(record.fee)) return "unsweepable"
  return amounts
}

function getNameClaimStore(): NameClaimStore {
  return NameClaimStore.get(webStorage)
}

// ── Detection settle signal ────────────────────────────────────────────────────
//
// Detection's identity writes notify nothing.
// Every path out of the boot tick — including a failed one — signals here so the presentation gate
// re-reads the identity instead of holding a render from before the tick.

const settleListeners = new Set<() => void>()

/** Fires on every path out of a detection tick, including a failed one. */
export function onDetectionSettled(listener: () => void): () => void {
  settleListeners.add(listener)
  return () => settleListeners.delete(listener)
}

/** How many ticks settled: the snapshot a view re-renders on. */
let settles = 0
const detectionSettles = () => settles

function markDetectionSettled(): void {
  settles++
  for (const listener of [...settleListeners]) listener()
}

// ── Detection deps + tick ──────────────────────────────────────────────────────

/** Maps an on-chain nameHash back to a locally-known plaintext tag (adoption gate). */
export async function resolveLocalTag(
  nameHash: Hex,
  config: WebWalletConfig,
): Promise<string | null> {
  const identity = loadWalletIdentity()
  if (!identity) return null
  const tuple = await getOxideTuple(config)
  const ensDomain = requireTupleField(tuple, "ensDomain")
  return matchWireNameHash(identity.handle, ensDomain, nameHash)
}

/** The resume machine's deps plus the L1 client a confirmed tick reuses for the NameClaim cache. */
export interface WebDetectionDeps extends OxideResumeDeps {
  publicClient: PublicClient
}

export async function buildWebDetectionDeps(
  config: WebWalletConfig,
  extras: Pick<OxideResumeDeps, "getSignDeps"> = {},
): Promise<WebDetectionDeps> {
  const { tuple, env, publicClient } = await oxideEnvFor(config)
  return {
    env,
    l1: createOxideL1Reader(publicClient),
    publicClient,
    deposits: createRegistrationDepositReader({
      publicClient,
      registrationRoute: deploymentSipaRoute(tuple, OxideSipaIntent.Registration),
      registry: requireTupleField(tuple, "registry") as `0x${string}`,
      // Resolved from the registry, not the manifest: an absent or stale pin makes front-core
      // fall back to the registry, whose controller-era build has no schedule immutables.
      registrationController: await scheduleSource(config, publicClient as never),
      store: { get: (sipa) => session().sipaDeposits.get(sipa) },
      // The record holds no bearer material; the saved terms carry the signed amounts. The record
      // names the tag those terms priced, which one device's shared account cannot.
      termsFor: (account: string) => {
        const record = latestRegistration(loadedRegistrations(), account)
        const amounts = signedSchedule(record?.terms)
        return record && amounts && amounts.fee === BigInt(record.fee)
          ? { fee: amounts.fee, minDeposit: amounts.min }
          : undefined
      },
    }),
    // The open session's, read at each use: a signup replaces the visitor's session in place.
    registrations: {
      get view() {
        return session().registrations.view
      },
      get: (sipa, w) => session().registrations.get(sipa, w),
      apply: (sipa, event, w) => session().registrations.apply(sipa, event, w),
      start: (event) => session().registrations.start(event),
    },
    close: closeRegistration,
    resolveLocalTag: (nameHash) => resolveLocalTag(nameHash, config),
    sweepSent: async (sipa, txHash) =>
      void (await session().sipaDeposits.apply(sipa, { type: "sweepSent", txHash })),
    oweBroadcast: (record, owed) => session().oweRegistrationBroadcast(record, owed),
    // The boot tick passes no extras and stays unlock-free; the wallet-bound loop and the pending
    // step's forced retry supply the sign deps a spent-rail renewal needs.
    ...extras,
  }
}

/**
 * A close the Registry, the claim server or a moved derivation decided. A lost name retracts the
 * identity that presents it, in the same write: a lost name is never shown as owned.
 */
export async function closeRegistration(
  record: PendingRegistrationRecord,
  event: RegistrationClose,
): Promise<void> {
  const lost = event.type === "replaced" || event.outcome !== "confirmed"
  const identity = loadWalletIdentity()
  const { registrations, namespace } = session()
  await pageDatabase().write(async (w) => {
    await registrations.apply(record.sipaAddress, event, w.scoped(namespace.prefix))
    if (lost && isIdentityRecord(identity, record)) stageIdentityCleared(w)
  })
}

/**
 * One detection tick and what a confirmation owes. Marks the presentation gate settled whatever the
 * outcome, including a failed tick, which must not pin pending copy forever on a network blip.
 */
export async function runDetectionTick(
  deps: WebDetectionDeps,
  opts: ResumeOptions = {},
): Promise<OxideResume> {
  // The tick may close the record it runs on, which `currentRegistration` then no longer finds.
  const records = loadedRegistrations()
  const selected = opts.expectedRecord
    ? latestRegistration(records, opts.expectedRecord.account)
    : currentRegistration(records)
  try {
    const resume = await resumeOxideRegistration(deps, opts)
    const record = selected && registrationAt(loadedRegistrations(), selected.sipaAddress)
    if (resume.outcome === "confirmed" && record?.phase === "confirmed") {
      settleConfirmedTag(record)
      applyConfirmedSideEffects(deps, record)
    }
    return resume
  } finally {
    markDetectionSettled()
  }
}

/**
 * What a confirmation owes beyond settling the identity: the funnel event and the NameClaim cache
 * the first sponsored batch subscribes with. Both are best-effort — identity settlement is
 * authoritative, and a missing cache entry costs only a recovery log scan at subscribe time.
 */
function applyConfirmedSideEffects(
  deps: WebDetectionDeps,
  record: PendingRegistrationRecord,
): void {
  // Deposit → confirmed comes from the durable record, so it survives the reload that a per-tab
  // analytics session does not. `fundedAt` is the closest custody marker in the deposit model.
  if (record.fundedAt !== undefined) {
    fireOnboardingEvent("onboarding_tag_claimed", {
      custody_to_confirmed_ms: Date.now() - record.fundedAt,
    })
  }
  void cacheNameClaimFromLog(deps.publicClient, deps.env.registry, record).catch(warnCacheFailure)
}

/** The subject of a cache write: which account to read the log from, and who to file it under. */
export interface ConfirmedClaimSubject {
  account: string
  tag: string
  l2Address: string
}

function warnCacheFailure(err: unknown): void {
  console.warn("[webRegistration] NameClaim cache write failed:", err)
}

/**
 * Cache the `NameClaimed` entry the Registry actually holds, keyed by L2 account, and return the
 * record (null when the Registry logged nothing for the account). Never the domain signer's
 * response: a reissued signature carries a different nonce/deadline than the one on chain, and
 * the cache's whole contract is that every entry is the on-chain artifact.
 */
export async function cacheNameClaimFromLog(
  publicClient: PublicClient,
  registry: Address,
  subject: ConfirmedClaimSubject,
): Promise<NameClaimRecord | null> {
  const log = await readNameClaimLog(publicClient, registry, subject.account as Address)
  if (!log) return null
  const record: NameClaimRecord = {
    address: subject.l2Address,
    handle: subject.tag,
    nameHash: log.nameHash,
    signature: log.signature,
    nonce: log.nonce,
    deadline: log.deadline,
  }
  await getNameClaimStore().put(record)
  return record
}

/**
 * The same cache write for a session that saw confirmation itself — a precheck that found the name
 * already ours, or a sponsor 409 disambiguated to our own account. Fire-and-forget by construction:
 * a missing entry costs the first sponsored batch one log scan, so it must never sit in front of
 * the flow that produced it.
 */
export function cacheConfirmedNameClaim(
  config: WebWalletConfig,
  subject: ConfirmedClaimSubject,
): void {
  void (async () => {
    const tuple = await getOxideTuple(config)
    const registry = requireTupleField(tuple, "registry") as Address
    await cacheNameClaimFromLog(l1PublicClient(config), registry, subject)
  })().catch(warnCacheFailure)
}

/** The tag is confirmed: the session's passkey remembers it, and its name grant is spent. */
function settleConfirmedTag(record: PendingRegistrationRecord): void {
  if (!isIdentityRecord(loadWalletIdentity(), record)) return
  const credentialId = getActiveCredentialId()
  if (credentialId) {
    void bestEffort("unknown", rememberUsertag(getConfig().rpId, credentialId, record.tag))
  }
  clearNameGrant(record.tag)
}

/** The non-deferrable boot tick — mounted on app load, before and independent of unlock. */
export async function runBootDetection(config: WebWalletConfig): Promise<OxideResume> {
  // No record → nothing to detect; settle the gate without building RPC deps.
  const records = await loadRecords(session().registrations.view)
  if (!currentRegistration(records)) {
    markDetectionSettled()
    return { outcome: "idle", nextMs: 0 }
  }
  // The deps build makes its own network calls; a failure there must settle the gate too, or a
  // boot-time blip pins the pending presentation for the whole session.
  let deps: WebDetectionDeps
  try {
    deps = await buildWebDetectionDeps(config)
  } catch (err) {
    markDetectionSettled()
    throw err
  }
  return runDetectionTick(deps)
}

// ── Foreground detection loop ───

const FAST_POLL_MS = 5_000
const SLOW_POLL_MS = 45_000
const POLL_JITTER_MS = 10_000
const GRACE_MS = FAST_POLL_MS

/**
 * Foreground poll while a record is open. The band follows the record's STATE, not its age: a
 * record with custody (or a seen receipt) is what the user is actively waiting on — confirmation
 * is the deposit-address gate — so it stays fast until the machine itself asks for room (the
 * `nextAttemptAt` floor carries every backoff, e.g. web's no-re-sign 30s) or escalates. Slow is
 * for records the fast cadence cannot help: escalated, another chain's, or never-submitted ones
 * whose only path forward is a user action. Idles when no record is open and re-arms via the
 * store listener when one appears — that listener also fires the first tick, so custody →
 * confirmed is observed within the fast cadence rather than one interval late. A hidden tab arms
 * nothing; returning to visible ticks and restarts the cadence. Sign deps come only through
 * `buildDeps`; each tick is single-flight. The boot tick stays separate — it owns the no-record settle. A
 * record younger than the grace window is left alone: its own foreground session is still settling
 * the bundle POST.
 */
export function startDetectionLoop(
  config: WebWalletConfig,
  registrations: Pick<RegistrationStore, "view">,
  overrides: {
    buildDeps?: () => Promise<WebDetectionDeps>
    tick?: (deps: WebDetectionDeps) => Promise<OxideResume>
  } = {},
): () => void {
  const buildDeps = overrides.buildDeps ?? (() => buildWebDetectionDeps(config))
  const tickOnce = overrides.tick ?? ((deps: WebDetectionDeps) => runDetectionTick(deps))
  let disposed = false
  let inFlight = false
  let visible = document.visibilityState !== "hidden"
  let timer: ReturnType<typeof setTimeout> | null = null
  let deps: Promise<WebDetectionDeps> | null = null
  /** The last tick's floor: the earliest time another tick may help, ms epoch. */
  let notBefore = 0

  const tick = async () => {
    if (disposed) return
    // A write or a return to the tab must not cut short the last tick's floor.
    if (inFlight || Date.now() < notBefore) {
      schedule()
      return
    }
    // No record: nothing to detect (the load-time list emit lands here too) — the listener
    // re-arms on the next change. Too fresh: the foreground session is still settling the POST.
    const record = currentRegistration(registrations.view.get().records)
    if (!record || Date.now() - record.startTime < GRACE_MS) {
      schedule()
      return
    }
    inFlight = true
    try {
      deps ??= buildDeps()
      notBefore = Date.now() + (await tickOnce(await deps)).nextMs
    } catch (err) {
      deps = null
      console.warn("[webRegistration] detection tick failed:", err)
    } finally {
      inFlight = false
    }
    schedule()
  }

  const schedule = () => {
    if (disposed) return
    if (timer) clearTimeout(timer)
    // Hidden tabs poll nothing: a tick that finished after the tab went away would otherwise re-arm
    // behind the visibility handler that just disarmed it. Returning visible ticks and re-arms.
    if (!visible) return
    const record = currentRegistration(registrations.view.get().records)
    if (!record) return // the store listener re-arms when a record appears
    // Slow predicates first — a wrong-chain record can be custody-proven, and its tick returns
    // "pending" without stamping a backoff, so the fast rule would otherwise spin on it.
    const slow =
      record.l1ChainId !== config.l1ChainId ||
      isRegistrationEscalated(record) ||
      !hasCustody(record)
    const base = slow ? SLOW_POLL_MS : FAST_POLL_MS
    // The record's own backoff is a floor: a tick that failed against a struggling dependency
    // asks for more room than the state-keyed cadence would give it.
    const requested = Math.max(base, notBefore - Date.now())
    timer = setTimeout(() => void tick(), requested + Math.random() * POLL_JITTER_MS)
  }

  // Ticking (not merely scheduling) on a list change is what makes custody → confirmed prompt:
  // the promotion write fires the listener, and the tick's own grace/single-flight guards absorb
  // the too-fresh and already-running cases.
  const unsubscribe = registrations.view.subscribe(() => void tick())
  const onVisibility = () => {
    visible = document.visibilityState !== "hidden"
    if (visible) void tick()
    else if (timer) clearTimeout(timer)
  }
  document.addEventListener("visibilitychange", onVisibility)
  schedule()

  return () => {
    disposed = true
    if (timer) clearTimeout(timer)
    unsubscribe()
    document.removeEventListener("visibilitychange", onVisibility)
  }
}

// ── Live-record discovery ──────────────────────────────────────────────────────

/** The name is coming: an L1 deposit landed at the SIPA (funded) or the relayer already swept it. */
export function hasCustody(record: PendingRegistrationRecord): boolean {
  return record.fundedAt !== undefined || record.sweptAt !== undefined
}

/** The deposit left the address for the portal: only the registry read is still to come. */
export function registrationSwept(
  record: Pick<PendingRegistrationRecord, "sweptAt" | "sweepTxHash">,
): boolean {
  return record.sweptAt !== undefined || record.sweepTxHash !== undefined
}

// ── Tag presentation gate ──────────────────────────────────────────────────────

const isIdentityRecord = (
  identity: WalletIdentity | null,
  record: PendingRegistrationRecord,
): identity is WalletIdentity =>
  identity?.handle === record.tag &&
  identity.address.toLowerCase() === record.l2Address.toLowerCase()

/**
 * True while the identity must render as claiming-in-progress: its tag's record exists and is not
 * confirmed, or the records failed to load. A failed record keeps it true, so a name the chain
 * refused is never shown as owned. So does an unread recovery notice: `needs_recovery` closes the
 * record `confirmed`.
 */
export function isTagPresentationPending(identity: WalletIdentity | null): boolean {
  // Records that failed to load are unknown, never none: the tag keeps rendering as claiming.
  if (identity?.handle && session().registrations.view.get().failed) return true
  const record = [...loadedRegistrations()]
    .sort((a, b) => b.startTime - a.startTime)
    .find((r) => isIdentityRecord(identity, r))
  if (!record) return false
  return record.phase !== "confirmed" || recoveryOwed(record)
}

/** The recovery notice is still the user's to read. */
const recoveryOwed = (record: PendingRegistrationRecord) =>
  record.notice?.recovery === true && record.notice.acknowledged !== true

/** Re-renders on the records of the session the view runs in, and on each settled tick. */
function useRegistrationReads(): void {
  useStore(useSession().registrations.view)
  useSyncExternalStore(onDetectionSettled, detectionSettles)
}

/** Render-level gate for home/deposit tag surfaces; also gates DepositScreen's mount effects. */
export function useTagPresentationPending(): boolean {
  useRegistrationReads()
  return isTagPresentationPending(loadWalletIdentity())
}

/**
 * True once the open record is past the silent-retry bounds. Background ticks are detection-only
 * from here, so the claiming copy must stop reading as "any moment now" and steer to the pending
 * step's manual retry.
 */
export function useRegistrationEscalated(): boolean {
  useRegistrationReads()
  return registrationUiState(currentRegistration(loadedRegistrations())) === "escalated"
}

/**
 * True for an open record whose address the relayer never heard about and whose background driver
 * has stopped re-sending it. Only the pending step's forced retry publishes it now, so no surface
 * may ask for a deposit at it: money sent there is not swept until the claim is published.
 */
export function useRegistrationPublishStalled(record: PendingRegistrationRecord | null): boolean {
  const escalated = useRegistrationEscalated()
  return record !== null && !record.broadcast && escalated
}

/**
 * Whether a surface may show the record's address. Until its broadcast lands nothing sweeps a deposit
 * there. A record whose predecessor spent the rail is never broadcast; only a manual sweep registers it.
 */
export function registrationAddressPublished(record: PendingRegistrationRecord): boolean {
  return record.broadcast || record.replaced?.broadcastSpent === true
}

// ── Logout gate ────────────────────────────────────────────────────────────────

/**
 * Whether a claim for this wallet on this chain is still being driven. Logout is refused while one
 * is; an escalated record has stopped retrying on its own and no longer holds the user.
 */
export function logoutBlockedByRegistration(
  records: readonly PendingRegistrationRecord[],
  identity: WalletIdentity | null,
  l1ChainId: number,
  nowMs: number = Date.now(),
): boolean {
  if (!identity) return false
  const address = identity.address.toLowerCase()
  return records.some(
    (r) =>
      !isTerminalRegistrationPhase(r.phase) &&
      r.l2Address.toLowerCase() === address &&
      r.l1ChainId === l1ChainId &&
      !isRegistrationEscalated(r, nowMs),
  )
}

export function isLogoutBlockedByRegistration(): boolean {
  // Records that cannot be read may hold funds in flight.
  if (session().registrations.view.get().failed) return true
  return logoutBlockedByRegistration(
    loadedRegistrations(),
    loadWalletIdentity(),
    getConfig().l1ChainId,
  )
}

// ── Lost-race notice ───────────────────────────────────────────────────────────

/** A lost name the user has not been told about: which tag went, and which steer to offer.
 *  `recovery` means the account holds a different name — steer to enter, never to a new claim. */
export interface LostRegistrationNotice {
  kind: "taken" | "failed" | "recovery"
  tag: string
}

/** The record whose loss the user has not been told about: a recovery first, else a failure. */
function owedNotice(): PendingRegistrationRecord | null {
  const records = loadedRegistrations()
  const recovery = [...records].sort((a, b) => b.startTime - a.startTime).find(recoveryOwed)
  if (recovery) return recovery
  const failed = latestFailedRegistration(records)
  return failed && !failed.notice?.acknowledged ? failed : null
}

/**
 * The lost outcome still owed to the user. Retraction wipes the identity but leaves the record, so
 * the steer survives the reload that a lost race otherwise sends the user through as a stranger.
 */
export function lostRegistrationNotice(): LostRegistrationNotice | null {
  const record = owedNotice()
  if (!record) return null
  if (record.phase === "confirmed") return { kind: "recovery", tag: record.tag }
  return { kind: record.phase === "failed_taken" ? "taken" : "failed", tag: record.tag }
}

/** One-shot: the notice renders until the user takes it in, and a later loss surfaces its own. */
export async function acknowledgeLostRegistration(): Promise<void> {
  const record = owedNotice()
  if (record)
    await session().registrations.apply(record.sipaAddress, { type: "noticeAcknowledged" })
}

/**
 * The user gave up on the open claim. Closing the record is what reopens the tag surfaces: while
 * it stays open the deposit gate stays shut. The pending identity goes with it — the name may yet
 * land on chain, and a name the wallet no longer tracks must never be presented as owned.
 *
 * Refused (`false`) while the op may still land: a stamped attempt or a promoted hash means the
 * bundler could hold it, and closing the record would discard the only watcher for a name about to
 * become the user's. Those settle to confirmed or failed on their own, and both have a flow.
 */
export async function abandonPendingRegistration(account?: string): Promise<boolean> {
  const records = loadedRegistrations()
  const record = account ? latestRegistration(records, account) : currentRegistration(records)
  if (!record) return true
  if (hasCustody(record)) return false
  const identity = loadWalletIdentity()
  // A pending identity must never be presented as owned.
  const retract =
    (!account || isIdentityRecord(identity, record)) && isTagPresentationPending(identity)
  const { registrations, namespace } = session()
  await pageDatabase().write(async (w) => {
    await registrations.apply(record.sipaAddress, { type: "abandoned" }, w.scoped(namespace.prefix))
    if (retract) stageIdentityCleared(w)
  })
  return true
}
