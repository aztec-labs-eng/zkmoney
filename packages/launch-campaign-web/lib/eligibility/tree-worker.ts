// Web Worker that hashes the downloaded tree's Merkle layers off the UI thread (seconds of
// Poseidon2 at production tree sizes). Receives the tree JSON, posts back the full layer stack
// (bigint[][] survives structured clone) for EligibilityChecker to reuse.

/// <reference lib="webworker" />

import { MerkleTree } from "./imt"
import type { EligibleAddressTreeJson } from "./tree"

self.onmessage = (event: MessageEvent<EligibleAddressTreeJson>) => {
  try {
    const tree = new MerkleTree(event.data.leaves.map((l) => BigInt(l.leaf)))
    self.postMessage({ ok: true, layers: tree.layers })
  } catch (err) {
    self.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}
