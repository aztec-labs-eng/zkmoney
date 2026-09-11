/**
 * The extension's own pipeline over the pool: the same leaves and lanes the proving document
 * proves in the browser, imported and never restated, with `concurrency` set to the pool's width
 * so the page leaves, the stream and the body chain prove together.
 */

import { missingCircuits, proveInvoice } from "../../../../mail-extension/src/prove/node.js"
import type {
  CircuitId,
  InvoiceProgress,
  InvoiceProof,
} from "../../../../mail-extension/src/prove/node.js"
import { pooledPort, type PoolSize } from "./pool.js"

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
  size: PoolSize
  /** Spins every worker up with every circuit loaded, so the first job pays none of that. */
  warm: () => Promise<void>
  dispose: () => Promise<void>
}

const CIRCUITS: CircuitId[] = [
  "leaf",
  "leafFinal",
  "leafB64",
  "leafB64Bound",
  "inflate",
  "pageFigures",
  "objectsFile",
  "objectsOpen",
  "objectsVisit",
  "objectsDraws",
  "objectsFont",
  "objectsNode",
  "objects",
]

export function nodePipeline(options: { workers?: number; threads?: number } = {}): NodePipeline {
  const port = pooledPort(options)
  return {
    size: port.size,
    missing: () => missingCircuits(),
    prove: (body, headers, onProgress) =>
      proveInvoice(body, headers, port, { onProgress, concurrency: port.size.workers }),
    warm: () => port.warm(CIRCUITS),
    dispose: () => port.dispose(),
  }
}
