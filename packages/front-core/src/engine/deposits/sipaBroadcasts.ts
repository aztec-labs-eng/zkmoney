/**
 * Runs the SIPA broadcasts this wallet owes, one at a time, until each has landed. A SIPA's funds
 * reach the user only once its broadcast tells the relayer it exists. Registrations go first, since
 * no deposit broadcast is sponsored before the name lands; then funded addresses, then the user's
 * own, then the pool, each oldest first. One runs at a time because every sponsored broadcast spends
 * the account's subscription note, and the PXE cannot see a pending spend. Each attempt first asks
 * whether the broadcast already landed, and a failed one retries after a backoff, without end. Every
 * attempt runs as the job's Operation, which holds the hash the chain decides.
 */
import { bestEffort, WalletError, toFailure, type Failure } from "../errors"
import type { Database } from "../store/database"
import type { Operations } from "../operations/operations"
import { loadRecords, type RecordSet } from "../store/persistentStore"
import type { Service } from "../runtime/service"
import { task, within, type Task } from "../runtime/runtime"
import type {
  BroadcastJob,
  BroadcastSource,
  SipaBroadcast,
  SipaBroadcastWait,
  SipaRelayRequest,
  SipaDeposit,
  SipaDeposits,
} from "./sipaDeposits"
import { selectSipaDeposit } from "./sipaDeposits"
import type { ReadonlyStore } from "../store/store"

/** A job that cannot run yet: a locked wallet, a rail not open yet. It runs again at `until`. */
export interface BroadcastDeferral {
  deferred: { until: number; wait?: SipaBroadcastWait }
}

/** What an executor returns when it cannot run the job yet; `wait` says what it waits for. */
export const broadcastDeferral = (until: number, wait?: SipaBroadcastWait): BroadcastDeferral => ({
  deferred: { until, wait },
})

/** A job whose source is of type `T`. */
export type BroadcastJobOf<T extends BroadcastSource["type"]> = BroadcastJob & {
  source: Extract<BroadcastSource, { type: T }>
}

/**
 * Saves a proven broadcast's hash before the node takes the tx, with the relay requests the tx
 * makes on a relay deployment.
 */
export type BroadcastTxSaver = (
  txHash: string,
  relayRequests?: readonly SipaRelayRequest[],
) => Promise<void>

export interface BroadcastExecutor<J extends BroadcastJob = BroadcastJob> {
  /**
   * What the job waits for before an attempt is worth making, such as funds for a relay to sweep.
   * A waiting job is deferred with no chain read, no proof and no Operation.
   */
  waits?(job: J): Promise<BroadcastDeferral | undefined>
  /** The broadcast already landed: an earlier page sent it, or another device did. */
  landed(job: J): Promise<boolean>
  /**
   * Build and send it. `onTxHash` must resolve before the node takes the tx: it saves the hash, so
   * a page that stops mid-send leaves the chain to decide. Resolves with the hash once the node
   * accepted the tx, or with a deferral when the job cannot run yet. Throws
   * `WalletError("deposit.addressRetired")` when nothing is left to publish.
   */
  send(
    job: J,
    attempt: { operationId?: string; onTxHash: BroadcastTxSaver },
  ): Promise<string | BroadcastDeferral>
  /**
   * The broadcast landed, however the task learned it: the owner's records follow. `txHash` is
   * the attempt the chain included, when the job's Operation holds it. A deferral leaves the job
   * open: the records cannot follow yet.
   */
  onLanded?(job: J, txHash: string | undefined): Promise<BroadcastDeferral | void> | void
}

/** One executor per source type. */
export type BroadcastExecutors = {
  [T in BroadcastSource["type"]]: BroadcastExecutor<BroadcastJobOf<T>>
}

export type BroadcastTxState = "included" | "pending" | "dropped"

/** How often a sent broadcast's receipt is read. */
export const SENT_POLL_MS = 5_000

/** How long a broadcast waits for an unlock or a claim server before asking again. */
export const BROADCAST_WAIT_MS = 30_000

/** Every record's broadcast, with its address. */
export function broadcastJobs(records: readonly SipaDeposit[]): BroadcastJob[] {
  return records.flatMap((r) =>
    r.broadcast ? [{ ...r.broadcast, address: r.sipaAddress.toLowerCase() }] : [],
  )
}

/** The broadcast of `address`, if one is owed or landed. */
export function broadcastJob(
  records: readonly SipaDeposit[],
  address: string,
): BroadcastJob | undefined {
  const record = selectSipaDeposit({ records }, address)
  return record?.broadcast && { ...record.broadcast, address: address.toLowerCase() }
}

const rank = (job: BroadcastJob) =>
  job.fundedAt !== undefined ? 0 : job.kind === "registration" ? 1 : job.kind === "deposit" ? 2 : 3

/** Jobs that wait their turn: open, and blocked only by the queue. */
function contenders(jobs: readonly BroadcastJob[]): BroadcastJob[] {
  const open = jobs.filter((job) => job.state !== "landed")
  if (open.some((job) => job.state === "proving" || job.state === "sent")) return []
  const registrations = open.filter((job) => job.kind === "registration")
  return registrations.length > 0 ? registrations : open
}

/** The broadcast that runs next, if one is due. */
export function nextBroadcast(
  jobs: readonly BroadcastJob[],
  now: number,
): BroadcastJob | undefined {
  return contenders(jobs)
    .filter((job) => (job.retryAt ?? 0) <= now)
    .sort((a, b) => rank(a) - rank(b) || a.createdAt - b.createdAt)[0]
}

/** Resolves true once the broadcast landed, false once an attempt fails or the job ends without one. */
export function broadcastSettled(
  view: ReadonlyStore<RecordSet<SipaDeposit>>,
  address: string,
): Promise<boolean> {
  let failures: number | undefined
  return watchJob(view, address, (job) => {
    failures ??= job?.failures ?? 0
    return job?.state === "landed" ? true : !job || job.failures > failures ? false : undefined
  })
}

/** Resolves once no attempt is proving or sent: it landed, failed, waits for its turn, or is gone. */
export function broadcastAttemptEnded(
  view: ReadonlyStore<RecordSet<SipaDeposit>>,
  address: string,
): Promise<void> {
  return watchJob(view, address, (job) =>
    job?.state === "proving" || job?.state === "sent" ? undefined : true,
  ).then(() => undefined)
}

/** Settles with `decide`'s first defined answer over the loaded records. */
export function watchJob<T>(
  view: ReadonlyStore<RecordSet<SipaDeposit>>,
  address: string,
  decide: (job: BroadcastJob | undefined) => T | undefined,
): Promise<T> {
  return new Promise((resolve) => {
    let done = false
    const check = () => {
      const { records, loaded } = view.get()
      if (done || !loaded) return
      const outcome = decide(broadcastJob(records, address))
      if (outcome === undefined) return
      done = true
      off()
      resolve(outcome)
    }
    const off = view.subscribe(check)
    check()
  })
}

export interface SipaBroadcastsDeps<W> {
  wallet: Service<W>
  /** The session's database: a landing and its operation's settle commit together. */
  db: Pick<Database, "write">
  store: Pick<SipaDeposits, "view" | "ready" | "apply">
  operations: Pick<Operations, "begin" | "resume" | "apply" | "remove" | "release" | "get">
  executors(wallet: W): BroadcastExecutors
  /** Where a sent tx stands. An unreachable node reads as `pending`. */
  txState(wallet: W, txHash: string): Promise<BroadcastTxState>
  /** Runs one attempt behind the wallet's one-proof-at-a-time gate, or defers it while it is held. */
  runExclusive<T>(attempt: () => Promise<T>): Promise<T | BroadcastDeferral>
  /** True while the user's own transaction, or another background proof, runs. */
  busy?(): boolean
  /** The Operation a job's attempts run as. */
  describe(job: Pick<SipaBroadcast, "source">): {
    flow: string
    summary: string
    background?: boolean
  }
  now(): number
}

export interface SipaBroadcastsTask {
  task: Task
  /**
   * This page sends the address's tx itself. Its hash is saved before the node takes the tx, so
   * until the send settles the node may not know it yet: a held job is not decided or run.
   */
  hold(address: string): () => void
}

export function sipaBroadcasts<W>(deps: SipaBroadcastsDeps<W>): SipaBroadcastsTask {
  const { store, operations } = deps
  const { now } = deps
  const held = new Map<string, number>()

  const jobs = () => broadcastJobs(store.view.get().records).filter((job) => !held.has(job.address))
  const current = (job: BroadcastJob) => broadcastJob(store.view.get().records, job.address) ?? job

  /**
   * The owner's records follow first, told `txHash` when the chain included a sent one. False when
   * they could not: the job stays open.
   */
  const landed = async (executor: BroadcastExecutor, job: BroadcastJob, txHash?: string) => {
    const recorded = await bestEffort(
      "unknown",
      (async () => !(await executor.onLanded?.(current(job), txHash)))(),
    )
    if (!recorded) return false
    await landBroadcast(deps, job)
    return true
  }

  /**
   * Marks the job proving under the Operation this page owns for the attempt: its own, resumed, or
   * one begun once. Linked first: an Operation begun but never linked would belong to no job.
   */
  const own = async (job: BroadcastJob): Promise<string> => {
    const operationId = job.operationId ?? `broadcast_${job.address}_${now()}`
    const saved = await operations.get(operationId)
    await store.apply(job.address, { type: "broadcastProving", operationId })
    if (saved) await operations.resume(operationId)
    else await operations.begin({ operationId, ...deps.describe(job), resumable: true }, now())
    return operationId
  }

  const attempt = async (executor: BroadcastExecutor, job: BroadcastJob, signal: AbortSignal) => {
    const wait = await executor.waits?.(job)
    if (wait) {
      await store.apply(job.address, { type: "broadcastDeferred", ...wait.deferred })
      return
    }
    // A landing that cannot be read is no landing: the attempt asks the chain again next time. An
    // abort ends the attempt.
    if (await within(bestEffort("unknown", executor.landed(job)), "broadcast landed", { signal })) {
      if (!(await landed(executor, job)))
        await store.apply(job.address, { type: "broadcastDeferred", until: now() + SENT_POLL_MS })
      return
    }
    let operationId: string | undefined
    try {
      const owned = await own(job)
      operationId = owned
      const sent = await deps.runExclusive(() =>
        executor.send(job, {
          operationId: owned,
          // The Operation takes the hash as the job goes sent: the chain decides both from here.
          onTxHash: (txHash, relayRequests) =>
            deps.db.write(async (w) => {
              await store.apply(
                job.address,
                { type: "broadcastSent", ...(relayRequests ? { relayRequests } : {}) },
                w,
              )
              await operations.apply(owned, { type: "sent", txHash }, w)
            }),
        }),
      )
      if (typeof sent !== "string")
        await store.apply(job.address, { type: "broadcastDeferred", ...sent.deferred })
    } catch (err) {
      if (err instanceof WalletError && err.code === "deposit.addressRetired") {
        // Nothing was lost and nothing is worth reporting: the owner moved on.
        await dropBroadcast(deps, job.address)
      } else if (err instanceof WalletError && err.code === "deposit.broadcastTooLarge") {
        // The same calls would not fit the next attempt's tx either. Nothing was sent.
        await endBroadcast(deps, job.address, toFailure(err, "deposit.broadcastTooLarge"))
      } else if (current(job).state !== "sent") {
        // A sent job's tx may be on the node (a wait that timed out): the chain decides it.
        await store.apply(job.address, {
          type: "broadcastFailed",
          failure: toFailure(err, "deposit.broadcastFailed"),
          at: now(),
        })
      }
    } finally {
      if (operationId) operations.release(operationId)
    }
  }

  /** One step. True when another may follow at once. */
  const step = async (wallet: W, signal: AbortSignal): Promise<boolean> => {
    const executors = deps.executors(wallet)
    const executor = (job: BroadcastJob): BroadcastExecutor => executors[job.source.type]
    const open = jobs()
    const sent = open.find((job) => job.state === "sent")
    if (sent) {
      const txHash = sent.operationId && (await operations.get(sent.operationId))?.txHash
      if (!txHash) throw new WalletError("invariant", `sipaBroadcasts: ${sent.address} has no hash`)
      const state = await within(deps.txState(wallet, txHash), "broadcast state", { signal })
      if (state === "pending") return false
      if (state === "included") return landed(executor(sent), sent, txHash)
      await store.apply(sent.address, {
        type: "broadcastFailed",
        failure: { code: "deposit.broadcastDropped" },
        at: now(),
      })
      return true
    }
    if (deps.busy?.()) return false
    const job = nextBroadcast(open, now())
    if (!job) return false
    await attempt(executor(job), job, signal)
    return true
  }

  return {
    task: task("sipaBroadcasts", {
      needs: { wallet: deps.wallet },
      after: { firstBalance: true },
      every: SENT_POLL_MS,
      whenHidden: SENT_POLL_MS,
      backoff: { baseMs: 5_000, maxMs: 60_000 },
      async run({ wallet, signal }) {
        const records = await within(loadRecords(store.view), "sipaBroadcasts", { signal })
        // Runs go one at a time, so no attempt of this page is proving: a proving job is one an
        // earlier page or run left before its hash was saved. It is owed again.
        for (const job of broadcastJobs(records).filter((j) => j.state === "proving"))
          await store.apply(job.address, { type: "broadcastInterrupted" })
        while (!signal.aborted && (await step(wallet, signal)));
      },
    }),
    hold(address) {
      const key = address.toLowerCase()
      held.set(key, (held.get(key) ?? 0) + 1)
      let released = false
      return () => {
        if (released) return
        released = true
        const left = held.get(key)! - 1
        if (left > 0) held.set(key, left)
        else held.delete(key)
      }
    },
  }
}

/** What a job's writes take: its Store, the Operations and the clock. */
export type BroadcastWrites = Pick<
  SipaBroadcastsDeps<unknown>,
  "db" | "store" | "operations" | "now"
>

/** The job landed: it and its Operation's settle commit in one write. */
export function landBroadcast(
  deps: BroadcastWrites,
  job: Pick<BroadcastJob, "address" | "operationId">,
): Promise<void> {
  const { store, operations, now } = deps
  return deps.db.write(async (w) => {
    await store.apply(job.address, { type: "broadcastLanded" }, w)
    if (job.operationId) await operations.apply(job.operationId, { type: "settled", at: now() }, w)
  })
}

/**
 * No attempt can publish the job: it leaves its record, so nothing runs it again and no other job waits behind it,
 * and its Operation ends as failed with `failure`, in the same write.
 */
export function endBroadcast(
  deps: BroadcastWrites,
  address: string,
  failure: Pick<Failure, "code">,
): Promise<void> {
  const { store, operations, now } = deps
  return deps.db.write(async (w) => {
    const operationId = broadcastJob(store.view.get().records, address)?.operationId
    await store.apply(address, { type: "broadcastAbandoned" }, w)
    if (operationId)
      await operations.apply(
        operationId,
        { type: "failed", at: now(), failure: { code: failure.code } },
        w,
      )
  })
}

/** Nothing is left to publish: the job leaves its record, and its Operation goes in the same write. */
export function dropBroadcast(deps: BroadcastWrites, address: string): Promise<void> {
  const { store, operations } = deps
  return deps.db.write(async (w) => {
    const operationId = broadcastJob(store.view.get().records, address)?.operationId
    await store.apply(address, { type: "broadcastAbandoned" }, w)
    if (operationId) await operations.remove(operationId, w)
  })
}
