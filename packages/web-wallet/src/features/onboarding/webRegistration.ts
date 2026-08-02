/**
 * Web glue for the optimistic-registration machine: the durable pending store over plain
 * localStorage, the credential-free boot detection tick, the foreground poll loop that keeps
 * ticking while a record is open, and the presentation gate that keeps an unconfirmed tag
 * rendering as claiming-in-progress until the first detection settles. Detection needs no PXE,
 * no unlock, and no X session — a read-only account-service client plus public RPC.
 */
import { useSyncExternalStore } from "react"
import { createPublicClient } from "viem"
import {
  AccountServiceClient,
  PendingRegistrationStore,
  composeWireNameHash,
  createOxideL1Reader,
  fetchSignupResolver,
  oxideEnvFromTuple,
  resumeOxideRegistration,
  type OxideResumeDeps,
  type OxideResumeOutcome,
  type PendingRegistrationRecord,
  type ResumeOptions,
} from "@obsidion/front-core"
import type { Hex } from "viem"

import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"
import { l1Transport, type WebWalletConfig } from "../../config/env"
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

export async function buildWebDetectionDeps(config: WebWalletConfig): Promise<OxideResumeDeps> {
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
  deps: OxideResumeDeps,
  opts: ResumeOptions = {},
): Promise<OxideResumeOutcome> {
  try {
    const outcome = await resumeOxideRegistration(deps, opts)
    applyIdentityOutcome(outcome)
    return outcome
  } finally {
    markDetectionSettled()
  }
}

export function applyIdentityOutcome(outcome: OxideResumeOutcome): void {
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
  let deps: OxideResumeDeps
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
const FAST_POLL_WINDOW_MS = 60_000
const SLOW_POLL_MS = 45_000
const POLL_JITTER_MS = 10_000
const GRACE_MS = FAST_POLL_MS

/**
 * Foreground poll while a record is open: fast (5s) for the first minute after submission, then
 * slow (45s ± jitter). Idles when no record is open and re-arms via the store listener when one
 * appears — that listener is what flips the tag without a reload after an in-session submit.
 * Detection-only (never acquires sign deps); each tick is single-flight. The boot tick stays
 * separate — it owns the no-record settle — so the loop's first move is a schedule, not a tick.
 * A record younger than the grace window is left alone: its own foreground session is still
 * settling the bundle POST.
 */
export function startDetectionLoop(
  config: WebWalletConfig,
  overrides: {
    buildDeps?: () => Promise<OxideResumeDeps>
    tick?: (deps: OxideResumeDeps) => Promise<OxideResumeOutcome>
  } = {},
): () => void {
  const buildDeps = overrides.buildDeps ?? (() => buildWebDetectionDeps(config))
  const tickOnce = overrides.tick ?? ((deps: OxideResumeDeps) => runDetectionTick(deps))
  let disposed = false
  let inFlight = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let deps: Promise<OxideResumeDeps> | null = null

  const tick = async () => {
    if (disposed) return
    if (inFlight) {
      schedule()
      return
    }
    const record = getPendingStore().current()
    if (record && Date.now() - record.startTime < GRACE_MS) {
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
    const age = Date.now() - record.startTime
    const base = age < FAST_POLL_WINDOW_MS ? FAST_POLL_MS : SLOW_POLL_MS
    // The record's own backoff is a floor: a tick that failed against a struggling dependency
    // asks for more room than the age-based cadence would give it.
    const requested = Math.max(base, (record.nextAttemptAt ?? 0) - Date.now())
    timer = setTimeout(() => void tick(), requested + Math.random() * POLL_JITTER_MS)
  }

  const unsubscribe = getPendingStore().onListChanged(() => schedule())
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

// ── Finish-pending-setup discovery ─────────────────────────────────────────────

/** Custody is proven by a promoted hash (only an accepted/duplicate POST writes one) or a close. */
export function hasCustody(record: PendingRegistrationRecord): boolean {
  return record.userOpHash !== undefined || record.phase === "confirmed"
}

/**
 * The record whose ClaimFPC step is still owed: a live record carrying its claim, or one already
 * closed `confirmed` before the L2 step ran (invisible to `current()` — hence the dedicated
 * selector). Custody-gated: the subscription is one-per-account forever, so it must never be
 * spent for an op the bundler may never have received.
 */
export function pendingL2SetupRecord(): PendingRegistrationRecord | null {
  const store = getPendingStore()
  const current = store.current()
  if (current?.claim !== undefined && current.l2SetupComplete !== true && hasCustody(current)) {
    return current
  }
  return store.latestConfirmedNeedingL2Setup()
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

/** Render-level gate for home/receive tag surfaces; also gates ReceiveScreen's mount effects. */
export function useTagPresentationPending(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      settleListeners.add(onChange)
      const unsubscribe = getPendingStore().onListChanged(onChange)
      return () => {
        settleListeners.delete(onChange)
        unsubscribe()
      }
    },
    () => isTagPresentationPending(loadWalletIdentity(), detectionSettled, getPendingStore().current()),
  )
}

// ── L2-step completion (custody-gated caller side) ─────────────────────────────

/**
 * Consume the claim after a successful `connectFpc`. No-op when no record exists (the sync
 * path creates none).
 */
export async function completeL2Setup(oxideAccount: string): Promise<void> {
  const store = getPendingStore()
  await store.load()
  if (store.get(oxideAccount)) await store.markL2SetupComplete(oxideAccount)
}
