import type { Address } from "viem"
import { bestEffort, WalletError, toFailure } from "../errors"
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

export interface BroadcastDeferral {
  deferred: { until: number; wait?: SipaBroadcastWait }
}

export const broadcastDeferral = (until: number, wait?: SipaBroadcastWait): BroadcastDeferral => ({
  deferred: { until, wait },
})

export type BroadcastJobOf<T extends BroadcastSource["type"]> = BroadcastJob & {
  source: Extract<BroadcastSource, { type: T }>
}

export interface BroadcastExecutor<J extends BroadcastJob = BroadcastJob> {
  landed(job: J): Promise<boolean>
  send(
    job: J,
    attempt: {
      operationId?: string
      onTxHash: (txHash: string, tokens: readonly Address[]) => Promise<void>
    },
  ): Promise<string | BroadcastDeferral>
  onLanded?(job: J, txHash: string | undefined): Promise<BroadcastDeferral | void> | void
}

export type BroadcastExecutors = {
  [T in BroadcastSource["type"]]: BroadcastExecutor<BroadcastJobOf<T>>
}

export type BroadcastTxState = "included" | "pending" | "dropped"

export const SENT_POLL_MS = 5_000

export const BROADCAST_WAIT_MS = 30_000

export function broadcastJobs(records: readonly SipaDeposit[]): BroadcastJob[] {
  return records.flatMap((r) =>
    r.broadcast ? [{ ...r.broadcast, address: r.sipaAddress.toLowerCase() }] : [],
  )
}

export function broadcastJob(
  records: readonly SipaDeposit[],
  address: string,
): BroadcastJob | undefined {
  const record = selectSipaDeposit({ records }, address)
  return record?.broadcast && { ...record.broadcast, address: address.toLowerCase() }
}

const lowered = (tokens: readonly Address[]): Address[] => [
  ...new Set(tokens.map((t) => t.toLowerCase() as Address)),
]

const rank = (job: BroadcastJob) =>
  job.fundedAt !== undefined ? 0 : job.kind === "registration" ? 1 : job.kind === "deposit" ? 2 : 3

function contenders(jobs: readonly BroadcastJob[]): BroadcastJob[] {
  const open = jobs.filter((job) => job.state !== "landed")
  if (open.some((job) => job.state === "proving" || job.state === "sent")) return []
  const registrations = open.filter((job) => job.kind === "registration")
  return registrations.length > 0 ? registrations : open
}

export function nextBroadcast(
  jobs: readonly BroadcastJob[],
  now: number,
): BroadcastJob | undefined {
  return contenders(jobs)
    .filter((job) => (job.retryAt ?? 0) <= now)
    .sort((a, b) => rank(a) - rank(b) || a.createdAt - b.createdAt)[0]
}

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

export function broadcastAttemptEnded(
  view: ReadonlyStore<RecordSet<SipaDeposit>>,
  address: string,
): Promise<void> {
  return watchJob(view, address, (job) =>
    job?.state === "proving" || job?.state === "sent" ? undefined : true,
  ).then(() => undefined)
}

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
  db: Pick<Database, "write">
  store: Pick<SipaDeposits, "view" | "ready" | "apply">
  operations: Pick<Operations, "begin" | "resume" | "apply" | "remove" | "release" | "get">
  executors(wallet: W): BroadcastExecutors
  txState(wallet: W, txHash: string): Promise<BroadcastTxState>
  runExclusive<T>(attempt: () => Promise<T>): Promise<T | BroadcastDeferral>
  busy?(): boolean
  describe(job: Pick<SipaBroadcast, "source">): {
    flow: string
    summary: string
    background?: boolean
  }
  now(): number
}

export interface SipaBroadcastsTask {
  task: Task
  hold(address: string): () => void
}

export function sipaBroadcasts<W>(deps: SipaBroadcastsDeps<W>): SipaBroadcastsTask {
  const { store, operations } = deps
  const { now } = deps
  const held = new Map<string, number>()

  const jobs = () => broadcastJobs(store.view.get().records).filter((job) => !held.has(job.address))
  const current = (job: BroadcastJob) => broadcastJob(store.view.get().records, job.address) ?? job

  const landed = async (executor: BroadcastExecutor, job: BroadcastJob, txHash?: string) => {
    const recorded = await bestEffort(
      "unknown",
      (async () => !(await executor.onLanded?.(current(job), txHash)))(),
    )
    if (!recorded) return false
    await landBroadcast(deps, job)
    return true
  }

  const own = async (job: BroadcastJob): Promise<string> => {
    const operationId = job.operationId ?? `broadcast_${job.address}_${now()}`
    const saved = await operations.get(operationId)
    await store.apply(job.address, { type: "broadcastProving", operationId })
    if (saved) await operations.resume(operationId)
    else await operations.begin({ operationId, ...deps.describe(job), resumable: true }, now())
    return operationId
  }

  const attempt = async (executor: BroadcastExecutor, job: BroadcastJob, signal: AbortSignal) => {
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
          onTxHash: (txHash, tokens) =>
            deps.db.write(async (w) => {
              await store.apply(job.address, { type: "broadcastSent", tokens: lowered(tokens) }, w)
              await operations.apply(owned, { type: "sent", txHash }, w)
            }),
        }),
      )
      if (typeof sent !== "string")
        await store.apply(job.address, { type: "broadcastDeferred", ...sent.deferred })
    } catch (err) {
      if (err instanceof WalletError && err.code === "deposit.addressRetired") {
        await dropBroadcast(deps, job.address)
      } else if (current(job).state !== "sent") {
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

export type BroadcastWrites = Pick<
  SipaBroadcastsDeps<unknown>,
  "db" | "store" | "operations" | "now"
>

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

export function dropBroadcast(deps: BroadcastWrites, address: string): Promise<void> {
  const { store, operations } = deps
  return deps.db.write(async (w) => {
    const operationId = broadcastJob(store.view.get().records, address)?.operationId
    await store.apply(address, { type: "broadcastAbandoned" }, w)
    if (operationId) await operations.remove(operationId, w)
  })
}
