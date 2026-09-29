// The single boundary the app uses to produce a proof. It builds the circuit witness from the
// wallet signature (main thread, cheap) and runs the heavy UltraHonk proving in a Web Worker so
// the bb.js WASM work never blocks the UI. One proof covers one category; a wallet eligible for
// both categories claims them with two proofs.

import type { Hex } from "viem"
import type { InputMap } from "@noir-lang/noir_js"
import type { EligibleAddressCategoryId } from "../constants"
import type { EligibilityChecker } from "../local-check"
import { buildEligibilityInputs } from "./inputs"
import { eligibilityNullifier } from "./nullifier"

export interface ProofResult {
  /** UltraHonk proof bytes, hex-encoded for JSON transport. */
  proof: Hex
  merkleRoot: Hex
  nullifier: Hex
  category: EligibleAddressCategoryId
}

interface Pending {
  resolve: (proof: Hex) => void
  reject: (err: Error) => void
}

export class ProofNetworkError extends Error {}

let worker: Worker | null = null
let nextId = 0
const pending = new Map<number, Pending>()

/** A dead worker (failed WASM load, OOM, crash) never answers: reject everything pending and
 * drop the worker so the next generateProof spins up a fresh one (that is the retry path). */
function failAllPending(error: Error): void {
  const jobs = [...pending.values()]
  pending.clear()
  worker?.terminate()
  worker = null
  for (const job of jobs) job.reject(error)
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })
    worker.onmessage = (event: MessageEvent) => {
      const { id, ok, proof, error, network } = event.data
      const job = pending.get(id)
      if (!job) return
      pending.delete(id)
      if (ok) job.resolve(proof as Hex)
      else job.reject(network ? new ProofNetworkError(error) : new Error(error ?? "proving failed"))
    }
    worker.onerror = (event: ErrorEvent) => {
      if (event.message) failAllPending(new Error(`proving worker error: ${event.message}`))
      else failAllPending(new ProofNetworkError("proving worker failed to load"))
    }
    worker.onmessageerror = () => {
      failAllPending(new Error("proving worker message error"))
    }
  }
  return worker
}

function proveInWorker(inputs: InputMap): Promise<Hex> {
  const id = ++nextId
  return new Promise<Hex>((resolve, reject) => {
    pending.set(id, { resolve, reject })
    getWorker().postMessage({ id, inputs })
  })
}

export async function generateProof(req: {
  signature: Hex
  category: EligibleAddressCategoryId
  checker: EligibilityChecker
}): Promise<ProofResult> {
  const { inputs, merkleRoot } = await buildEligibilityInputs(req)
  const proof = await proveInWorker(inputs)
  return {
    proof,
    merkleRoot,
    nullifier: eligibilityNullifier(req.signature),
    category: req.category,
  }
}
