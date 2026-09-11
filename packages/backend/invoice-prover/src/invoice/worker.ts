/**
 * One thread of the pool: one bb.js at its share of the cores, one request at a time.
 *
 * Solving a leaf's witness is fifteen seconds of synchronous wasm, so nothing here shares a thread
 * with the service's event loop. A prove says when its witness is solved before it starts proving,
 * which is what lets the next leaf of a chain begin on another thread.
 */

import { parentPort, workerData } from "node:worker_threads"

import { createNodePort } from "../../../../mail-extension/src/prove/node.js"
import type {
  CircuitId,
  InputMap,
  ProvedCircuit,
  VerificationKey,
} from "../../../../mail-extension/src/prove/node.js"

export type WorkerRequest =
  | { id: string; kind: "prove"; circuit: CircuitId; inputs: InputMap; solved: boolean }
  | { id: string; kind: "verify"; circuit: CircuitId; proof: ProvedCircuit }
  | { id: string; kind: "vk"; circuit: CircuitId }
  | { id: string; kind: "warm"; circuits: CircuitId[] }

export type WorkerReport =
  | { id: string; kind: "solved"; publicInputs: string[] }
  | { id: string; kind: "done"; result: ProvedCircuit | boolean | VerificationKey | void }
  | { id: string; kind: "failed"; error: string }

const channel = parentPort
if (channel) {
  const { threads } = workerData as { threads?: number }
  const port = createNodePort(threads ? { threads } : {})
  channel.on("message", async (request: WorkerRequest) => {
    const say = (report: WorkerReport) => channel.postMessage(report)
    try {
      const p = await port
      switch (request.kind) {
        case "prove":
          say({
            id: request.id,
            kind: "done",
            result: await p.prove(
              request.circuit,
              request.inputs,
              request.solved
                ? {
                    onSolved: (publicInputs) =>
                      say({ id: request.id, kind: "solved", publicInputs }),
                  }
                : undefined,
            ),
          })
          return
        case "verify":
          say({
            id: request.id,
            kind: "done",
            result: await p.verify(request.circuit, request.proof),
          })
          return
        case "vk":
          say({ id: request.id, kind: "done", result: await p.vk(request.circuit) })
          return
        case "warm":
          for (const circuit of request.circuits) await p.vk(circuit)
          say({ id: request.id, kind: "done", result: undefined })
          return
      }
    } catch (error) {
      say({
        id: request.id,
        kind: "failed",
        error: error instanceof Error ? error.message : String(error),
      })
    }
  })
}
