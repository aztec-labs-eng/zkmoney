import type { Address } from "viem"
import { bestEffort, WalletError, toFailure, type ErrorCode } from "../errors"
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
  SipaDeposit,
  SipaDeposits,
} from "./sipaDeposits"
import { selectSipaDeposit } from "./sipaDeposits"
import type { ReadonlyStore } from "../store/store"
import type { BroadcastRelay } from "./broadcastRelays"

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

/** Saves a sent broadcast's hash, with the tokens it sweeps and its relay requests. */
export type BroadcastSentHook = (
  txHash: string,
  tokens: readonly Address[],
  relays?: readonly BroadcastRelay[],
) => Promise<void>

export interface BroadcastExecutor<J extends BroadcastJob = BroadcastJob> {
  /** The broadcast already landed: an earlier page sent it, or another device did. */
  landed(job: J): Promise<boolean>
  /**
   * Build and send it. `onTxHash` must resolve before the node takes the tx: it saves the hash, so
   * a page that stops mid-send leaves the chain to decide. It also takes the tokens the tx sweeps
   * and the relay requests it makes for them, which the record keeps: a token with no awaited
   * request is requested again. Resolves with the hash once the node accepted the tx, or with a
   * deferral when the job cannot run yet. Throws `WalletError("deposit.addressRetired")` when
   * nothing is left to publish.
   */
  send(
    job: J,
    attempt: {
      operationId?: string
      onTxHash: BroadcastSentHook
    },
  ): Promise<string | BroadcastDeferral>
  /**
   * The broadcast landed, however the task learned it: the owner's records follow. `txHash` is
   * the attempt the chain included, when the job's Operation holds it. A deferral leaves the job
   * open: the records cannot follow yet.
   */
  onLanded?(job: J, txHash: string | undefined): Promise<BroadcastDeferral | void> | void
  /** The chain dropped the job's tx, which a reorg may have done after it landed. */
  onDropped?(job: J): Promise<void>
}

/** One executor per source type. */
export type BroadcastExecutors = {
  [T in BroadcastSource["type"]]: BroadcastExecutor<BroadcastJobOf<T>>
}

/** Where a sent tx stands. A reorg can still drop an `included` one. */
export type BroadcastTxState = "included" | "pending" | "dropped"

/** How often a sent broadcast's receipt is read. */
export const SENT_POLL_MS = 5_000

/** How long a broadcast waits for an unlock or a claim server before asking again. */
export const BROADCAST_WAIT_MS = 30_000

/** How long a broadcast that the sponsor refused waits before it is tried again. */
export const BROADCAST_SPONSOR_WAIT_MS = 5 * 60_000

/** The sponsor's refusals that time lifts, as the wait each one is. Nothing was sent. */
const SPONSOR_WAITS: Partial<Record<ErrorCode, SipaBroadcastWait>> = {
  "sponsorship.allowanceExhausted": "allowance",
  "sponsorship.feesTooHigh": "fees",
}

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

/** `tokens` lowercase, each once. */
const lowered = (tokens: readonly Address[]): Address[] => [
  ...new Set(tokens.map((t) => t.toLowerCase() as Address)),
]

const rank = (job: BroadcastJob) =>
  job.fundedAt !== undefined ? 0 : job.kind === "registration" ? 1 : 2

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
  /** The chain dropped a sent tx: an allowance it opened is gone with it. */
  dropped?(): void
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
          onTxHash: (txHash, tokens, relays) =>
            deps.db.write(async (w) => {
              await store.apply(
                job.address,
                { type: "broadcastSent", tokens: lowered(tokens), relays: relays && [...relays] },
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
      } else if (current(job).state !== "sent") {
        // A sent job's tx may be on the node (a wait that timed out): the chain decides it.
        const wait = err instanceof WalletError ? SPONSOR_WAITS[err.code] : undefined
        await store.apply(
          job.address,
          wait
            ? { type: "broadcastDeferred", until: now() + BROADCAST_SPONSOR_WAIT_MS, wait }
            : {
                type: "broadcastFailed",
                failure: toFailure(err, "deposit.broadcastFailed"),
                at: now(),
              },
        )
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
      if (state !== "dropped") return landed(executor(sent), sent, txHash)
      // First: a landing its records still held would read as this job's.
      await executor(sent).onDropped?.(sent)
      await dropAttempt(deps, sent)
      deps.dropped?.()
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
 * The chain dropped the job's tx: the job is owed again and its Operation forgets the hash, in one
 * write. A broadcast then found on chain is not that tx, so no reorg pass reads the hash again.
 */
function dropAttempt(
  deps: BroadcastWrites,
  { address, operationId }: Pick<BroadcastJob, "address" | "operationId">,
): Promise<void> {
  const { store, operations, now } = deps
  const failure = { code: "deposit.broadcastDropped" } as const
  return deps.db.write(async (w) => {
    await store.apply(address, { type: "broadcastFailed", failure, at: now() }, w)
    if (operationId) await operations.apply(operationId, { type: "resumed" }, w)
  })
}

/**
 * A reorg took the landed tx of `operationId` off the chain: the job at `address` and its
 * Operation are sent again in one write, and the task decides them from there. False, with nothing
 * written, when the job moved on.
 */
export function reopenBroadcast(
  { db, store, operations }: Omit<BroadcastWrites, "now">,
  address: string,
  operationId: string,
): Promise<boolean> {
  return db.write(async (w) => {
    if (!(await store.apply(address, { type: "broadcastDemoted", operationId }, w))) return false
    if (!(await operations.apply(operationId, { type: "demoted" }, w)))
      throw new WalletError("invariant", `sipaBroadcasts: no ended operation ${operationId}`)
    return true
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
