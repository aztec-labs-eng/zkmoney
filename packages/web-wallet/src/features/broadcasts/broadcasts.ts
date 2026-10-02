/**
 * The wallet's side of front-core's broadcast ledger: the one ledger over wallet storage, the
 * executors that build each kind of SIPA broadcast, and the scheduler that runs them while the
 * wallet is up. Every SIPA this wallet derives is owed here until its broadcast lands.
 */
import {
  BroadcastAbandoned,
  BroadcastDeferred,
  BroadcastLedger,
  BroadcastScheduler,
  isTerminalRegistrationPhase,
  rebuildRegistrationBroadcast,
  recordRegistrationBroadcastSent,
  type BroadcastExecutor,
  type BroadcastJob,
  type PendingRegistrationRecord,
  type RegistrationBroadcastPayload,
} from "@obsidion/front-core"
import { ContractService, type ObsidionWallet } from "@obsidion/sdk"
import type { WebWalletConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { getOperationStore } from "../operations/operations"
import { onUserFlowsIdle, trackBackgroundProve, userFlowActive } from "../provingGate"
import { broadcastState } from "../deposit/sipaGateway"
import { buildRetrySignDeps } from "../onboarding/oxideOnboarding"
import { registrationBroadcastSeen, unlockedSessionKeys } from "../onboarding/registrationResume"
import { rememberReissuedClaim } from "../onboarding/registrationTerms"
import { buildWebDetectionDeps, getPendingStore } from "../onboarding/webRegistration"
import { createWebRegistrationBroadcaster } from "../onboarding/webRegistrationBroadcast"

/** How long a broadcast waits for an unlock or a claim server before asking again. */
const WAIT_MS = 30_000

let ledger: BroadcastLedger | undefined

export function getBroadcastLedger(): BroadcastLedger {
  return (ledger ??= new BroadcastLedger(webStorage))
}

/** Test-only: a fresh ledger over whatever storage the test set up. */
export function resetBroadcastsForTests(): void {
  ledger = undefined
  freshPayloads.clear()
}

/** When the sweep stops accepting the payload: its claim's deadline, or its signed terms' if sooner. */
export function payloadDeadlineMs(payload: RegistrationBroadcastPayload): number {
  const claim = payload.domainAuth.deadline
  const terms = payload.signedTerms.deadline
  return Number(terms > 0n && terms < claim ? terms : claim) * 1000
}

/** Payloads a session just signed, so the first attempt needs no re-sign. Gone on reload. */
const freshPayloads = new Map<string, RegistrationBroadcastPayload>()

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
 * Resolves true once the address's broadcast is with the network, false once an attempt at it
 * fails or the job ends without one.
 */
export function broadcastSettled(address: string): Promise<boolean> {
  const ledger = getBroadcastLedger()
  return new Promise((resolve) => {
    let failures: number | undefined
    const check = () => {
      const job = ledger.get(address)
      failures ??= job?.failures ?? 0
      const outcome =
        job?.state === "sent" || job?.state === "landed"
          ? true
          : !job || job.failures > failures
          ? false
          : undefined
      if (outcome === undefined) return
      off()
      resolve(outcome)
    }
    const off = ledger.onListChanged(check)
    void ledger.load().then(check)
  })
}

function registrationExecutor(wallet: ObsidionWallet, config: WebWalletConfig): BroadcastExecutor {
  const recordOf = (job: BroadcastJob) =>
    job.source.type === "registration" ? getPendingStore().get(job.source.account) : null

  /** The broadcast for a record whose session payload is gone: re-derived and re-signed. */
  const rebuild = async (
    record: PendingRegistrationRecord,
    keys: NonNullable<Awaited<ReturnType<typeof unlockedSessionKeys>>>,
  ) => {
    const signDeps = await buildRetrySignDeps(record.tag, keys, config)
    const { accountService } = signDeps
    const result = await rebuildRegistrationBroadcast(await buildWebDetectionDeps(config), record, {
      ...signDeps,
      accountService: {
        // A re-issued claim carries a new hold, and the stored terms follow it.
        signDomain: async (...args: Parameters<typeof accountService.signDomain>) => {
          const claim = await accountService.signDomain(...args)
          rememberReissuedClaim(record, claim)
          return claim
        },
      },
    })
    if (result.kind === "payload") return result.payload
    if (result.kind === "wait") throw new BroadcastDeferred(Date.now() + result.ms, result.reason)
    throw new BroadcastAbandoned(
      result.kind === "spent"
        ? "This registration's broadcast was already spent"
        : "The registration ended",
    )
  }

  return {
    landed: async (job) => {
      const record = recordOf(job)
      if (!record) return false
      return registrationBroadcastSeen({ ...record, sipaAddress: job.address }, config, wallet)
    },
    send: async (job, attempt) => {
      const record = recordOf(job)
      if (!record || isTerminalRegistrationPhase(record.phase))
        throw new BroadcastAbandoned("The registration ended")
      // An address the registration moved off (a refund at the earned price) is recovered, not
      // swept, and a predecessor that spent the rail left nothing to publish.
      if (record.sipaAddress.toLowerCase() !== job.address)
        throw new BroadcastAbandoned("The registration moved to another address")
      if (record.replaced?.broadcastSpent)
        throw new BroadcastAbandoned("This registration's broadcast was already spent")
      const keys = await unlockedSessionKeys(wallet)
      const owned =
        keys?.account.getAddress().toString().toLowerCase() === record.l2Address.toLowerCase()
      if (!keys || !owned) throw new BroadcastDeferred(Date.now() + WAIT_MS, "Waiting for unlock")
      // A cached payload whose claim or signed terms have lapsed would be refused at the sweep.
      const cached = freshPayloads.get(job.address)
      const fresh = cached && payloadDeadlineMs(cached) > Date.now() + WAIT_MS ? cached : undefined
      const payload = fresh ?? (await rebuild(record, keys))
      const broadcast = createWebRegistrationBroadcaster({
        wallet,
        account: keys.account,
        contractService: ContractService.getInstance(),
        config,
        handle: record.tag,
      })
      const txHash = await broadcast(payload, attempt)
      freshPayloads.delete(job.address)
      await recordRegistrationBroadcastSent(getPendingStore(), record.account, job.address)
      return txHash
    },
    // A broadcast found on chain, e.g. one an earlier page sent before it could stamp the record.
    onLanded: async (job) => {
      freshPayloads.delete(job.address)
      if (job.source.type !== "registration") return
      const record = getPendingStore().get(job.source.account)
      if (record && !record.broadcast)
        await recordRegistrationBroadcastSent(getPendingStore(), record.account, job.address)
    },
  }
}

/** Runs the ledger while this wallet is up; returns its stop. */
export function startBroadcasts(wallet: ObsidionWallet, config: WebWalletConfig): () => void {
  const scheduler = new BroadcastScheduler({
    ledger: getBroadcastLedger(),
    operations: getOperationStore(),
    executors: { registration: registrationExecutor(wallet, config) },
    txState: (txHash) => broadcastState(wallet, txHash),
    // Checked in the same synchronous block that registers the proof, so a user flow raised
    // during the attempt's reads makes it wait instead of colliding with it.
    runExclusive: async (_job, attempt) => {
      if (userFlowActive()) throw new BroadcastDeferred(Date.now(), "Waiting for your transaction")
      let txHash!: Awaited<ReturnType<typeof attempt>>
      await trackBackgroundProve(async () => {
        txHash = await attempt()
      })
      return txHash
    },
    scope: getActiveStorageId,
    busy: userFlowActive,
    describe: (job) =>
      job.kind === "pool" ? undefined : { flow: "deposit", summary: "Deposit address" },
  })
  let stopped = false
  let stop: (() => void) | undefined
  const offIdle = onUserFlowsIdle(() => scheduler.kick())
  void scheduler.recover().then(() => {
    if (!stopped) stop = scheduler.start()
  })
  return () => {
    stopped = true
    offIdle()
    stop?.()
  }
}
