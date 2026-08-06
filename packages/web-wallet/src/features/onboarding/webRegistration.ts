/**
 * Web glue for the optimistic-registration machine: the durable pending store over plain
 * localStorage, the credential-free boot detection tick, the foreground poll loop that keeps
 * ticking while a record is open, and the presentation gate that keeps an unconfirmed tag
 * rendering as claiming-in-progress until the first detection settles, and the one-shot notice a
 * lost name owes the user. Detection needs no PXE, no unlock, and no X session — a read-only
 * account-service client plus public RPC.
 */
import { useSyncExternalStore } from "react"
import { createPublicClient } from "viem"
import {
  AccountServiceClient,
  NameClaimStore,
  PendingRegistrationStore,
  composeWireNameHash,
  createOxideL1Reader,
  fetchSignupResolver,
  isRegistrationEscalated,
  oxideEnvFromTuple,
  registrationUiState,
  resumeOxideRegistration,
  type OxideResumeDeps,
  type OxideResumeOutcome,
  type PendingRegistrationRecord,
  type ResumeOptions,
} from "@obsidion/front-core"
import { readNameClaimLog } from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"

import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"
import { l1Transport, type WebWalletConfig } from "../../config/env"
import { fireEvent } from "../../lib/analytics"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import {
  confirmWalletIdentity,
  loadWalletIdentity,
  retractPendingWalletIdentity,
  type WalletIdentity,
} from "../identity/walletIdentity"

export function getPendingStore(): PendingRegistrationStore {
  return PendingRegistrationStore.get(new WebStorageAdapter())
}

function getNameClaimStore(): NameClaimStore {
  return NameClaimStore.get(new WebStorageAdapter())
}

// ── First-detection settle signal (drives the tag presentation gate) ───────────

let detectionSettled = false
const settleListeners = new Set<() => void>()

export function hasDetectionSettled(): boolean {
  return detectionSettled
}

function markDetectionSettled(): void {
  detectionSettled = true
  for (const listener of settleListeners) listener()
}

/** Test seam: a fresh test needs the boot gate unsettled again. */
export function resetDetectionSettledForTests(): void {
  detectionSettled = false
}

// ── Detection deps + tick ──────────────────────────────────────────────────────

/** Maps an on-chain nameHash back to a locally-known plaintext tag (adoption gate). */
async function resolveLocalTag(nameHash: Hex, config: WebWalletConfig): Promise<string | null> {
  const identity = loadWalletIdentity()
  if (!identity) return null
  const tuple = await getOxideTuple(config)
  const ensDomain = requireTupleField(tuple, "ensDomain")
  return composeWireNameHash(identity.handle, ensDomain).toLowerCase() === nameHash.toLowerCase()
    ? identity.handle
    : null
}

/** The resume machine's deps plus the L1 client a confirmed tick reuses for the NameClaim cache. */
export interface WebDetectionDeps extends OxideResumeDeps {
  /** Absent on deps a caller assembled by hand; a confirmed tick then skips the cache write. */
  publicClient?: PublicClient
}

export async function buildWebDetectionDeps(config: WebWalletConfig): Promise<WebDetectionDeps> {
  const tuple = await getOxideTuple(config)
  const publicClient = createPublicClient({ transport: l1Transport(config) })
  const resolver = await fetchSignupResolver(publicClient, tuple, config.network)
  const env = oxideEnvFromTuple(tuple, {
    resolver,
    l1ChainId: config.l1ChainId,
    accountFactory: requireTupleField(tuple, "accountFactory") as Hex,
  })
  return {
    env,
    l1: createOxideL1Reader(publicClient),
    publicClient: publicClient as PublicClient,
    readClient: new AccountServiceClient(config.accountServiceUrl, { readOnly: true }),
    pendingStore: getPendingStore(),
    resolveLocalTag: (nameHash) => resolveLocalTag(nameHash, config),
    // Deliberately no getSignDeps: boot detection is credential-free. Re-signing on web runs
    // through the foreground claim flow, behind the sign-in action.
  }
}

/**
 * One detection tick + the identity consequences: a lost race retracts a pending identity (a
 * lost name is never presented as owned), a confirm settles it. Marks the presentation gate
 * settled whatever the outcome — including a failed tick, which must not pin pending copy
 * forever on a network blip.
 */
export async function runDetectionTick(
  deps: WebDetectionDeps,
  opts: ResumeOptions = {},
): Promise<OxideResumeOutcome> {
  // The tick closes a confirming record, and a terminal record is invisible to current() — so the
  // account has to be in hand before it runs.
  const account = deps.pendingStore.current()?.account
  try {
    const outcome = await resumeOxideRegistration(deps, opts)
    applyIdentityOutcome(outcome)
    if (outcome === "confirmed" && account) {
      const record = getPendingStore().get(account)
      if (record) applyConfirmedSideEffects(deps, record)
    }
    return outcome
  } finally {
    markDetectionSettled()
  }
}

/**
 * What a confirmation owes beyond settling the identity: the funnel event, and the NameClaim cache
 * the first sponsored batch subscribes with. Both are best-effort — identity settlement is
 * authoritative, and a missing cache entry costs only a recovery log scan at subscribe time.
 */
function applyConfirmedSideEffects(deps: WebDetectionDeps, record: PendingRegistrationRecord): void {
  // Custody → confirmed comes from the durable record, so it survives the reload that a per-tab
  // analytics session does not.
  if (record.submittedAt !== undefined) {
    fireEvent("onboarding_tag_claimed", { custody_to_confirmed_ms: Date.now() - record.submittedAt })
  }
  const publicClient = deps.publicClient
  if (!publicClient) return
  void cacheNameClaim(publicClient, deps.env.registry, record).catch((err) => {
    console.warn("[webRegistration] NameClaim cache write failed:", err)
  })
}

/**
 * Cache the `NameClaimed` entry the Registry actually holds, keyed by L2 account. Never the domain
 * signer's response: a reissued signature carries a different nonce/deadline than the one on chain,
 * and the cache's whole contract is that every entry is the on-chain artifact.
 */
async function cacheNameClaim(
  publicClient: PublicClient,
  registry: Address,
  record: PendingRegistrationRecord,
): Promise<void> {
  const log = await readNameClaimLog(publicClient, registry, record.account as Address)
  if (!log) return
  await getNameClaimStore().put({
    address: record.l2Address,
    handle: record.tag,
    nameHash: log.nameHash,
    signature: log.signature,
    nonce: log.nonce,
    deadline: log.deadline,
  })
}

export function applyIdentityOutcome(outcome: OxideResumeOutcome): void {
  const identity = loadWalletIdentity()
  if (outcome === "needs_recovery" && identity?.pending) markRecoveryNotice(identity.handle)
  if (outcome === "taken" || outcome === "failed" || outcome === "needs_recovery") {
    retractPendingWalletIdentity()
  }
  if (outcome === "confirmed") confirmWalletIdentity()
}

/** The non-deferrable boot tick — mounted on app load, before and independent of unlock. */
export async function runBootDetection(config: WebWalletConfig): Promise<OxideResumeOutcome> {
  // No record → nothing to detect; settle the gate without building RPC deps.
  const store = getPendingStore()
  await store.load()
  if (!store.current()) {
    markDetectionSettled()
    return "idle"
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

// ── Foreground detection loop (parity with mobile's RegistrationResumeMount) ───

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
 * confirmed is observed within the fast cadence rather than one interval late. Detection-only
 * (never acquires sign deps); each tick is single-flight. The boot tick stays separate — it owns
 * the no-record settle. A record younger than the grace window is left alone: its own foreground
 * session is still settling the bundle POST.
 */
export function startDetectionLoop(
  config: WebWalletConfig,
  overrides: {
    buildDeps?: () => Promise<WebDetectionDeps>
    tick?: (deps: WebDetectionDeps) => Promise<OxideResumeOutcome>
  } = {},
): () => void {
  const buildDeps = overrides.buildDeps ?? (() => buildWebDetectionDeps(config))
  const tickOnce = overrides.tick ?? ((deps: WebDetectionDeps) => runDetectionTick(deps))
  let disposed = false
  let inFlight = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let deps: Promise<WebDetectionDeps> | null = null

  const tick = async () => {
    if (disposed) return
    if (inFlight) {
      schedule()
      return
    }
    // No record: nothing to detect (the load-time list emit lands here too) — the listener
    // re-arms on the next change. Too fresh: the foreground session is still settling the POST.
    const record = getPendingStore().current()
    if (!record || Date.now() - record.startTime < GRACE_MS) {
      schedule()
      return
    }
    inFlight = true
    try {
      deps ??= buildDeps()
      await tickOnce(await deps)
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
    const record = getPendingStore().current()
    if (!record) return // the store listener re-arms when a record appears
    // Slow predicates first — a wrong-chain record can be custody-proven, and its tick returns
    // "pending" without stamping a backoff, so the fast rule would otherwise spin on it.
    const slow =
      record.l1ChainId !== config.l1ChainId ||
      isRegistrationEscalated(record) ||
      (record.userOpHash === undefined && record.attempt === undefined)
    const base = slow ? SLOW_POLL_MS : FAST_POLL_MS
    // The record's own backoff is a floor: a tick that failed against a struggling dependency
    // asks for more room than the state-keyed cadence would give it.
    const requested = Math.max(base, (record.nextAttemptAt ?? 0) - Date.now())
    timer = setTimeout(() => void tick(), requested + Math.random() * POLL_JITTER_MS)
  }

  // Ticking (not merely scheduling) on a list change is what makes custody → confirmed prompt:
  // the promotion write fires the listener, and the tick's own grace/single-flight guards absorb
  // the too-fresh and already-running cases.
  const unsubscribe = getPendingStore().onListChanged(() => void tick())
  const onVisibility = () => {
    if (document.visibilityState === "visible") void tick()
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

/** Custody is proven by a promoted hash (only an accepted/duplicate POST writes one) or a close. */
export function hasCustody(record: PendingRegistrationRecord): boolean {
  return record.userOpHash !== undefined || record.phase === "confirmed"
}

/**
 * A live record whose op never reached the bundler — the session died before or during the POST,
 * or the credential expired. It is resumable, but only by re-running the claim, so the UI offers
 * status-check / start-over rather than the finish-setup step.
 */
export function pendingNoCustodyRecord(): PendingRegistrationRecord | null {
  const current = getPendingStore().current()
  return current && !hasCustody(current) ? current : null
}

// ── Tag presentation gate ──────────────────────────────────────────────────────

/**
 * True while the identity must render as claiming-in-progress: it is pending and either the
 * boot detection hasn't settled yet or the record is still non-terminal. Pure — the hook below
 * wires it to the live stores.
 */
export function isTagPresentationPending(
  identity: WalletIdentity | null,
  settled: boolean,
  currentRecord: PendingRegistrationRecord | null,
): boolean {
  if (!identity?.pending) return false
  if (!settled) return true
  return currentRecord !== null
}

function subscribeRegistration(onChange: () => void): () => void {
  settleListeners.add(onChange)
  const unsubscribe = getPendingStore().onListChanged(onChange)
  return () => {
    settleListeners.delete(onChange)
    unsubscribe()
  }
}

/** Render-level gate for home/receive tag surfaces; also gates ReceiveScreen's mount effects. */
export function useTagPresentationPending(): boolean {
  return useSyncExternalStore(subscribeRegistration, () =>
    isTagPresentationPending(loadWalletIdentity(), detectionSettled, getPendingStore().current()),
  )
}

/**
 * True once the open record is past the silent-retry bounds. Web has no re-sign driver behind it,
 * so the claiming copy must stop reading as "any moment now" and offer the manual path instead.
 */
export function useRegistrationEscalated(): boolean {
  return useSyncExternalStore(
    subscribeRegistration,
    () => registrationUiState(getPendingStore().current()) === "escalated",
  )
}

// ── Lost-race notice ───────────────────────────────────────────────────────────

/** A lost name the user has not been told about: which tag went, and which steer to offer. */
export interface LostRegistrationNotice {
  kind: "taken" | "failed"
  tag: string
}

const RECOVERY_NOTICE_KEY = "webwallet.registration.recovery"
const NOTICE_ACK_KEY = "webwallet.registration.noticeAck"

/**
 * `needs_recovery` closes the record `confirmed`, so it is invisible to `latestFailed()` and the
 * lost tag is only knowable from the identity about to be retracted. Never overwritten — the first
 * outcome is the one that lost the name.
 */
function markRecoveryNotice(tag: string): void {
  if (localStorage.getItem(RECOVERY_NOTICE_KEY)) return
  localStorage.setItem(RECOVERY_NOTICE_KEY, tag)
}

/**
 * The lost outcome still owed to the user. Retraction wipes the identity but leaves the record, so
 * the steer survives the reload that a lost race otherwise sends the user through as a stranger.
 */
export function lostRegistrationNotice(): LostRegistrationNotice | null {
  const recoveryTag = localStorage.getItem(RECOVERY_NOTICE_KEY)
  if (recoveryTag) return { kind: "failed", tag: recoveryTag }
  const failed = getPendingStore().latestFailed()
  if (!failed || failed.account === localStorage.getItem(NOTICE_ACK_KEY)) return null
  return { kind: failed.phase === "failed_taken" ? "taken" : "failed", tag: failed.tag }
}

/** One-shot: the notice renders until the user takes it in. A later loss surfaces its own. */
export function acknowledgeLostRegistration(): void {
  localStorage.removeItem(RECOVERY_NOTICE_KEY)
  const failed = getPendingStore().latestFailed()
  if (failed) localStorage.setItem(NOTICE_ACK_KEY, failed.account)
}

/**
 * The user gave up on the open claim. Closing the record is what reopens the tag surfaces: an
 * escalated record has no driver left on web, and while it stays open the deposit gate stays shut.
 * The pending identity goes with it — the name may yet land on chain, and a name the wallet no
 * longer tracks must never be presented as owned.
 */
export async function abandonPendingRegistration(): Promise<void> {
  const record = getPendingStore().current()
  if (!record) return
  await getPendingStore().close(record.account, "failed_terminal")
  retractPendingWalletIdentity()
  acknowledgeLostRegistration()
}
