/**
 * The thread the tree proves on.
 *
 * Solving a leaf's witness is fifteen seconds of synchronous wasm, and a service whose event loop
 * is held that long answers no poll and drops its keep-alive sockets. So the pipeline runs here,
 * one port for the life of the thread, and the main thread only ever relays messages. One job at
 * a time is the caller's rule; this thread just does what it is handed.
 */

import { parentPort, workerData } from "node:worker_threads"

import { createNodePort, proveInvoice } from "../../../../mail-extension/src/prove/node.js"
import type { InvoiceProgress, InvoiceProof } from "./pipeline.js"

export interface WorkerJob {
  id: string
  body: Uint8Array
  headers: string
}

export type WorkerReport =
  | ({ kind: "progress"; id: string } & InvoiceProgress)
  | { kind: "done"; id: string; proof: InvoiceProof }
  | { kind: "failed"; id: string; error: string }

const channel = parentPort
if (channel) {
  const { threads } = workerData as { threads?: number }
  const port = createNodePort(threads ? { threads } : {})
  channel.on("message", async (job: WorkerJob) => {
    const say = (report: WorkerReport) => channel.postMessage(report)
    try {
      const proof = await proveInvoice(job.body, job.headers, await port, {
        onProgress: (progress) => say({ kind: "progress", id: job.id, ...progress }),
      })
      say({ kind: "done", id: job.id, proof })
    } catch (error) {
      say({
        kind: "failed",
        id: job.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  })
}
