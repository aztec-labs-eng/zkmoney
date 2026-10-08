// Web Worker that runs bb.js proving off the UI thread. It receives a prebuilt Noir InputMap,
// produces the proof, and posts back the hex proof + public inputs (or an error message, flagged when
// a download failed). See ./index.ts for the main-thread client.

/// <reference lib="webworker" />

import type { InputMap } from "@noir-lang/noir_js"
import isNetworkError from "is-network-error"
import { proveEligibility } from "./prove"

export interface ProveRequest {
  id: number
  inputs: InputMap
}

self.onmessage = async (event: MessageEvent<ProveRequest>) => {
  const { id, inputs } = event.data
  try {
    const { proof, publicInputs } = await proveEligibility(inputs)
    self.postMessage({ id, ok: true, proof, publicInputs })
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      network: isNetworkError(err),
    })
  }
}
