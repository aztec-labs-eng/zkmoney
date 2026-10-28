/**
 * The wallet's side of front-core's broadcast ledger: the one ledger over wallet storage, what
 * owes it a broadcast, and the scheduler that runs it while the wallet is up. Every SIPA this
 * wallet derives is owed here until its broadcast lands.
 */
import {
  BroadcastDeferred,
  BroadcastLedger,
  BroadcastScheduler,
  type BroadcastSchedulerDeps,
  type PendingRegistrationRecord,
  type RegistrationBroadcastPayload,
} from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { walletStorage } from "../../platform/storage/walletStorage"
import { getOperationStore } from "../operations/operations"
import {
  backgroundProveReserved,
  onBackgroundProvesEnded,
  onUserFlowsIdle,
  trackBackgroundProve,
  userFlowActive,
} from "../provingGate"
import { broadcastState } from "./broadcastState"

/** How long a broadcast waits for an unlock or a claim server before asking again. */
export const WAIT_MS = 30_000

/** Why the ledger waits on a broadcast, as the executors report it to a status row. */
export const WAITING_FOR_UNLOCK = "Waiting for unlock"
export const WAITING_FOR_REGISTRATION = "Waiting for the tag to register"
/** A rebuild needs the passkey, which only the user's tap may raise. */
export const WAITING_FOR_TAP = "Waiting for your tap"
export const WAITING_FOR_BALANCE_MOVE = "Waiting for the balance move"

let ledger: BroadcastLedger | undefined

export function getBroadcastLedger(): BroadcastLedger {
  return (ledger ??= new BroadcastLedger(webStorage))
}

/** Test-only: a fresh ledger over whatever storage the test set up. */
export function resetBroadcastsForTests(): void {
  ledger = undefined
  freshPayloads.clear()
  tapped.clear()
}

/** When the sweep stops accepting the payload: its claim's deadline, or its signed terms' if sooner. */
export function payloadDeadlineMs(payload: RegistrationBroadcastPayload): number {
  const claim = payload.domainAuth.deadline
  const terms = payload.signedTerms.deadline
  return Number(terms > 0n && terms < claim ? terms : claim) * 1000
}

const PAYLOAD_PREFIX = "webwallet.registration.payload."

const payloadJson = (payload: RegistrationBroadcastPayload) =>
  JSON.stringify(payload, (_, v: unknown) =>
    typeof v === "bigint" ? { $bigint: v.toString() } : v,
  )

const payloadFromJson = (raw: string) =>
  JSON.parse(raw, (_, v: unknown) =>
    v && typeof v === "object" && Object.keys(v).length === 1 && "$bigint" in v
      ? BigInt((v as { $bigint: string }).$bigint)
      : v,
  ) as RegistrationBroadcastPayload

/**
 * Signed payloads by SIPA address, kept in wallet storage so a reload reuses them while their
 * deadline holds instead of signing again.
 */
class PayloadCache {
  private readonly held = new Map<string, RegistrationBroadcastPayload>()

  get(address: string): RegistrationBroadcastPayload | undefined {
    const key = address.toLowerCase()
    const cached = this.held.get(key)
    if (cached) return cached
    try {
      const raw = walletStorage.getItem(PAYLOAD_PREFIX + key)
      if (!raw) return undefined
      const payload = payloadFromJson(raw)
      this.held.set(key, payload)
      return payload
    } catch {
      return undefined
    }
  }

  has(address: string): boolean {
    return this.get(address) !== undefined
  }

  set(address: string, payload: RegistrationBroadcastPayload): void {
    const key = address.toLowerCase()
    this.held.set(key, payload)
    try {
      walletStorage.setItem(PAYLOAD_PREFIX + key, payloadJson(payload))
    } catch {
      // Kept for this page only.
    }
  }

  delete(address: string): void {
    const key = address.toLowerCase()
    this.held.delete(key)
    try {
      walletStorage.removeItem(PAYLOAD_PREFIX + key)
    } catch {
      // Nothing was stored.
    }
  }

  clear(): void {
    this.held.clear()
    try {
      for (const key of walletStorage.keys())
        if (key.startsWith(PAYLOAD_PREFIX)) walletStorage.removeItem(key)
    } catch {
      // Nothing was stored.
    }
  }
}

/** Payloads this wallet signed, so an attempt within their deadline needs no re-sign. */
export const freshPayloads = new PayloadCache()

/** Registration broadcasts the user tapped to finish: their next rebuild may raise the passkey. */
const tapped = new Set<string>()

/** Whether the next attempt at `address` came from the user's tap. Each tap covers one attempt. */
export function takeRegistrationTap(address: string): boolean {
  return tapped.delete(address.toLowerCase())
}

/** The user's tap on "Finish registration": the rebuild runs now and may ask for the passkey. */
export async function finishRegistrationFromTap(address: string): Promise<void> {
  tapped.add(address.toLowerCase())
  await getBroadcastLedger().retryNow(address)
}

/** The session's payload, kept for when a sheet shows the address and owes its broadcast. */
export function rememberRegistrationPayload(
  sipaAddress: string,
  payload: RegistrationBroadcastPayload,
): void {
  freshPayloads.set(sipaAddress.toLowerCase(), payload)
}

/**
 * Owe a registration's broadcast. `payload` is the session's own, so the first attempt reuses it;
 * `now` drops a backoff, for the user's own retry.
 */
export async function oweRegistrationBroadcast(
  record: Pick<PendingRegistrationRecord, "account" | "sipaAddress">,
  opts: { payload?: RegistrationBroadcastPayload; now?: boolean } = {},
): Promise<void> {
  const address = record.sipaAddress.toLowerCase()
  if (opts.payload) freshPayloads.set(address, opts.payload)
  const ledger = getBroadcastLedger()
  await ledger.enqueue({
    address,
    kind: "registration",
    scope: getActiveStorageId(),
    source: { type: "registration", account: record.account },
  })
  if (opts.now) await ledger.retryNow(address)
}

/**
 * Owe a backup passkey rotation's deposit-address broadcast; the record under `owner` rebuilds it.
 * `republishSince`, for an address paid again: only a landing at or past that block settles the job.
 */
export async function oweRotationBroadcast(
  owner: string,
  sipaAddress: string,
  republishSince?: number,
): Promise<void> {
  await getBroadcastLedger().enqueue({
    address: sipaAddress.toLowerCase(),
    kind: "deposit",
    scope: getActiveStorageId(),
    source: { type: "rotation", owner },
    ...(republishSince === undefined ? {} : { republishSince }),
  })
}

/**
 * Resolves once the address's broadcast landed, through however many failed attempts; rejects once
 * the job is gone without landing.
 */
export async function broadcastLanded(address: string): Promise<void> {
  while (!(await broadcastSettled(address))) {
    if (!getBroadcastLedger().get(address)) throw new Error("the address's broadcast was dropped")
  }
}

/**
 * Resolves true once the address's broadcast landed, false once an attempt at it fails or the job
 * ends without one.
 */
export function broadcastSettled(address: string): Promise<boolean> {
  const ledger = getBroadcastLedger()
  return new Promise((resolve) => {
    let failures: number | undefined
    const check = () => {
      const job = ledger.get(address)
      failures ??= job?.failures ?? 0
      const outcome =
        job?.state === "landed" ? true : !job || job.failures > failures ? false : undefined
      if (outcome === undefined) return
      off()
      resolve(outcome)
    }
    const off = ledger.onListChanged(check)
    void ledger.load().then(check)
  })
}

/**
 * Resolves once no attempt at the address's broadcast is proving or sent: it landed, failed, waits
 * for its turn, or is gone.
 */
export function broadcastAttemptEnded(address: string): Promise<void> {
  const ledger = getBroadcastLedger()
  return new Promise((resolve) => {
    const check = () => {
      const state = ledger.get(address)?.state
      if (state === "proving" || state === "sent") return
      off()
      resolve()
    }
    const off = ledger.onListChanged(check)
    void ledger.load().then(check)
  })
}

/** Runs the ledger while this wallet is up; returns its stop. */
export function startBroadcasts(
  wallet: ObsidionWallet,
  executors: BroadcastSchedulerDeps["executors"],
): () => void {
  const scheduler = new BroadcastScheduler({
    ledger: getBroadcastLedger(),
    operations: getOperationStore(),
    executors,
    txState: (txHash) => broadcastState(wallet, txHash),
    // Checked in the same synchronous block that registers the proof, so a user flow raised
    // during the attempt's reads makes it wait instead of colliding with it. An attempt never waits
    // its turn behind another background proof: it reads as proving, and a user flow may wait on it.
    runExclusive: async (_job, attempt) => {
      if (userFlowActive()) throw new BroadcastDeferred(Date.now(), "Waiting for your transaction")
      if (backgroundProveReserved())
        throw new BroadcastDeferred(Date.now(), "Waiting for another transaction")
      let txHash!: Awaited<ReturnType<typeof attempt>>
      await trackBackgroundProve(async () => {
        txHash = await attempt()
      })
      return txHash
    },
    scope: getActiveStorageId,
    busy: () => userFlowActive() || backgroundProveReserved(),
    describe: (job) =>
      job.kind === "pool"
        ? undefined
        : {
            flow: "deposit",
            summary:
              job.source.type === "pot"
                ? "Pot deposit address"
                : job.source.type === "rotation"
                ? "Backup passkey"
                : "Deposit address",
            background: true,
          },
  })
  let stopped = false
  let stop: (() => void) | undefined
  const offIdle = onUserFlowsIdle(() => scheduler.kick())
  const offEnded = onBackgroundProvesEnded(() => scheduler.kick())
  void scheduler.recover().then(() => {
    if (!stopped) stop = scheduler.start()
  })
  return () => {
    stopped = true
    offIdle()
    offEnded()
    stop?.()
  }
}
