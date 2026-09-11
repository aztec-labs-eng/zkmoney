/**
 * A tree stand-in for the route suites: it records what it was handed and answers with a
 * proof-shaped object. Nothing it returns proves anything; it exists so the job model around
 * proving is tested in milliseconds.
 */

import type { InvoiceProgress, InvoiceProof, NodePipeline } from "../../src/invoice/pipeline.js"

export interface FakePipeline extends NodePipeline {
  seen: { body: Uint8Array; headers: string }[]
  release: () => void
}

export function fakeProof(leaves = 2): InvoiceProof {
  return {
    bodyDigest: "00".repeat(32),
    bytes: 0,
    leaves: Array.from({ length: leaves }, () => ({
      claim: {} as InvoiceProof["leaves"][number]["claim"],
      proofFields: ["0x01"],
    })),
    keys: {} as InvoiceProof["keys"],
    timings: [],
    totalMs: 1,
    provedAt: 0,
    attachment: null,
  }
}

export function fakePipeline(
  options: { hold?: boolean; fail?: string; missing?: string[]; progress?: InvoiceProgress } = {},
): FakePipeline {
  const seen: FakePipeline["seen"] = []
  let unblock: () => void = () => {}
  const gate = options.hold
    ? new Promise<void>((resolve) => {
        unblock = resolve
      })
    : Promise.resolve()
  return {
    seen,
    release: () => unblock(),
    missing: () => options.missing ?? [],
    size: { workers: 1, threads: 1 },
    warm: async () => undefined,
    dispose: async () => undefined,
    async prove(body, headers, onProgress) {
      seen.push({ body, headers })
      if (options.progress) onProgress(options.progress)
      await gate
      if (options.fail) throw new Error(options.fail)
      return fakeProof()
    },
  }
}
