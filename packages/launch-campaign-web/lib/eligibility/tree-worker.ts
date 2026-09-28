// Web Worker that hashes the downloaded tree's Merkle layers off the UI thread (a minute of
// Poseidon2 at production tree sizes). Takes the packed leaf hashes and posts every layer back in
// the same packed form, transferred rather than copied, for the layer cache and EligibilityChecker.

/// <reference lib="webworker" />

import { MerkleTree } from "./imt"
import { packFields, unpackFields } from "./wire"

self.onmessage = (event: MessageEvent<Uint8Array>) => {
  try {
    const layers = new MerkleTree(unpackFields(event.data)).layers.map(packFields)
    self.postMessage({ ok: true, layers }, { transfer: layers.map((layer) => layer.buffer) })
  } catch (err) {
    self.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}
