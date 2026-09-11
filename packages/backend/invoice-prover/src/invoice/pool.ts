/**
 * One `ProvingPort` over a pool of worker threads, each holding its own bb.js at a slice of the
 * cores. A tree is a dozen independent proofs and one chain of three, so the pool is what turns
 * minutes of one worker into the length of the chain; the orchestration that keeps the seam checks
 * in order runs on the calling thread and only ever sees a port.
 *
 * Sizing: a worker is ~6 GiB at 16 threads, so `os.totalmem()` bounds the pool at eight per worker
 * and the cores bound it at `MIN_WORKER_THREADS` each; one job never has more than `MAX_WORKERS`
 * proofs in flight, so a bigger pool only serves a second job.
 */

import { cpus, totalmem } from "node:os"
import { Worker } from "node:worker_threads"

import type {
  CircuitId,
  InputMap,
  ProvedCircuit,
  ProveHooks,
  ProvingPort,
  VerificationKey,
} from "../../../../mail-extension/src/prove/node.js"
import { log } from "../logging.js"
import type { WorkerReport, WorkerRequest } from "./worker.js"

/** `MAX_PAGE_LEAVES` page leaves, the inflate proof and one leaf of the body chain at once. */
export const MAX_WORKERS = 14
const MIN_WORKER_THREADS = 12
const WORKER_BYTES = 8 * 1024 ** 3
/** bb.js in Node: past this the threads contend for the wasm heap rather than share the work. */
const MAX_WORKER_THREADS = 128

export interface PoolSize {
  workers: number
  threads: number
}

export function poolSize(
  wanted: { workers?: number; threads?: number } = {},
  host = { cpus: cpus().length, totalmem: totalmem() },
): PoolSize {
  const byCpu = Math.floor(host.cpus / MIN_WORKER_THREADS)
  const byMemory = Math.floor(host.totalmem / WORKER_BYTES)
  const workers = wanted.workers ?? Math.max(1, Math.min(byCpu, byMemory, MAX_WORKERS))
  const threads =
    wanted.threads ?? Math.max(1, Math.min(Math.floor(host.cpus / workers), MAX_WORKER_THREADS))
  return { workers, threads }
}

export interface PoolPort extends ProvingPort {
  readonly size: PoolSize
  /** Every worker up with every circuit loaded and its key computed, so the first job pays none of it. */
  warm(circuits: readonly CircuitId[]): Promise<void>
}

interface Task {
  request: WorkerRequest
  hooks?: ProveHooks
  startedAt: number
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

interface Slot {
  worker: Worker | null
  task: Task | null
}

export function pooledPort(options: { workers?: number; threads?: number } = {}): PoolPort {
  const size = poolSize(options)
  const slots: Slot[] = Array.from({ length: size.workers }, () => ({ worker: null, task: null }))
  const queue: Task[] = []
  const keys = new Map<CircuitId, Promise<VerificationKey>>()
  let disposed = false

  const spawn = (slot: Slot): Worker => {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), {
      workerData: { threads: size.threads },
      // The thread loads TypeScript the way the process does, under tsx and under vitest alike.
      execArgv: ["--import", "tsx"],
    })
    worker.on("message", (report: WorkerReport) => {
      const task = slot.task
      if (!task || task.request.id !== report.id) return
      if (report.kind === "solved") {
        log("witness solved", {
          ...about(task.request),
          slot: slots.indexOf(slot),
          ms: Date.now() - task.startedAt,
        })
        task.hooks?.onSolved?.(report.publicInputs)
        return
      }
      slot.task = null
      log(report.kind === "done" ? "task done" : "task failed", {
        ...about(task.request),
        slot: slots.indexOf(slot),
        ms: Date.now() - task.startedAt,
      })
      if (report.kind === "done") task.resolve(report.result)
      else task.reject(new Error(report.error))
      dispatch()
    })
    const gone = (why: string) => {
      if (slot.worker === worker) slot.worker = null
      const task = slot.task
      slot.task = null
      task?.reject(new Error(why))
      if (!disposed) dispatch()
    }
    worker.on("error", (error) => gone(`the proving thread failed: ${error.message}`))
    worker.on("exit", (code) => gone(`the proving thread exited (${code})`))
    return worker
  }

  const dispatch = (): void => {
    for (const slot of slots) {
      if (queue.length === 0) return
      if (slot.task) continue
      slot.worker ??= spawn(slot)
      slot.task = queue.shift()!
      slot.task.startedAt = Date.now()
      log("task started", {
        ...about(slot.task.request),
        slot: slots.indexOf(slot),
        queued: queue.length,
      })
      slot.worker.postMessage(slot.task.request)
    }
  }

  let nextId = 0
  type Unaddressed = WorkerRequest extends infer R
    ? R extends WorkerRequest
      ? Omit<R, "id">
      : never
    : never
  const run = <T>(request: Unaddressed, hooks?: ProveHooks): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (disposed) return reject(new Error("the pool is disposed"))
      queue.push({
        request: { ...request, id: `${nextId++}` } as WorkerRequest,
        hooks,
        startedAt: 0,
        resolve: resolve as (value: unknown) => void,
        reject,
      })
      dispatch()
    })

  return {
    size,
    vk(circuit) {
      let pending = keys.get(circuit)
      if (!pending) {
        pending = run<VerificationKey>({ kind: "vk", circuit })
        keys.set(circuit, pending)
        pending.catch(() => keys.delete(circuit))
      }
      return pending
    },
    prove(circuit: CircuitId, inputs: InputMap, hooks?: ProveHooks) {
      return run<ProvedCircuit>(
        { kind: "prove", circuit, inputs, solved: !!hooks?.onSolved },
        hooks,
      )
    },
    verify(circuit, proof) {
      return run<boolean>({ kind: "verify", circuit, proof })
    },
    async warm(circuits) {
      await Promise.all(slots.map(() => run<void>({ kind: "warm", circuits: [...circuits] })))
      await Promise.all(circuits.map((circuit) => this.vk(circuit)))
    },
    async dispose() {
      disposed = true
      for (const task of queue.splice(0)) task.reject(new Error("the pool is disposed"))
      await Promise.all(slots.map((slot) => slot.worker?.terminate()))
    },
  }
}

/** A task as the log names it: what it is and which circuit, never what it carries. */
const about = (request: WorkerRequest): { kind: string; circuit: string } => ({
  kind: request.kind,
  circuit: request.kind === "warm" ? `${request.circuits.length} circuits` : request.circuit,
})
