/**
 * The extension's own pipeline, on a worker thread: the same leaves and lanes the proving document
 * proves in the browser, imported and never restated. The thread lives as long as the process and
 * holds the one port; a thread that dies fails what it was proving and is replaced on the next job.
 */

import { randomUUID } from "node:crypto"
import { Worker } from "node:worker_threads"

import { missingCircuits } from "../../../../mail-extension/src/prove/node.js"
import type { InvoiceProgress, InvoiceProof } from "../../../../mail-extension/src/prove/node.js"
import type { WorkerJob, WorkerReport } from "./worker.js"

export type { InvoiceProgress, InvoiceProof }

export type InvoicePipeline = (
  body: Uint8Array,
  headers: string,
  onProgress: (progress: InvoiceProgress) => void,
) => Promise<InvoiceProof>

export interface NodePipeline {
  prove: InvoicePipeline
  /** Which circuits are neither compiled nor archived. Empty means every one is on disk. */
  missing: () => string[]
}

interface Pending {
  onProgress: (progress: InvoiceProgress) => void
  resolve: (proof: InvoiceProof) => void
  reject: (error: Error) => void
}

export function nodePipeline(options: { threads?: number } = {}): NodePipeline {
  let worker: Worker | null = null
  const pending = new Map<string, Pending>()

  const spawn = (): Worker => {
    const spawned = new Worker(new URL("./worker.ts", import.meta.url), {
      workerData: { threads: options.threads },
      // The thread loads TypeScript the way the process does, under tsx and under vitest alike.
      execArgv: ["--import", "tsx"],
    })
    spawned.on("message", (report: WorkerReport) => {
      const job = pending.get(report.id)
      if (!job) return
      if (report.kind === "progress") {
        const { kind: _kind, id: _id, ...progress } = report
        job.onProgress(progress)
        return
      }
      pending.delete(report.id)
      if (report.kind === "done") job.resolve(report.proof)
      else job.reject(new Error(report.error))
    })
    const gone = (why: string) => {
      if (worker === spawned) worker = null
      for (const [id, job] of pending) {
        pending.delete(id)
        job.reject(new Error(why))
      }
    }
    spawned.on("error", (error) => gone(`the proving thread failed: ${error.message}`))
    spawned.on("exit", (code) => gone(`the proving thread exited (${code})`))
    return spawned
  }

  return {
    missing: () => missingCircuits(),
    prove: (body, headers, onProgress) =>
      new Promise<InvoiceProof>((resolve, reject) => {
        worker ??= spawn()
        const id = randomUUID()
        pending.set(id, { onProgress, resolve, reject })
        worker.postMessage({ id, body, headers } satisfies WorkerJob)
      }),
  }
}
