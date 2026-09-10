/**
 * Where the compiled circuits come from, for the build and for the node proving tests.
 *
 * Two places, in order: `target/`, which `nargo compile` writes, and a gzipped copy committed
 * beside the circuits. The compiled one wins when it exists, so a machine that just recompiled
 * proves what it compiled. The archive is what makes a checkout without a matching nargo — or
 * without nargo at all — able to build an extension that proves.
 *
 * They are committed gzipped because the bytecode is already gzipped base64 inside the JSON, and it
 * is one file per circuit rather than a container this would have to learn to read.
 */

import { existsSync, readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"

export type TreeCircuit = "leaf" | "leafFinal" | "leafB64"

/** Every circuit the extension proves. The payout half is not a leaf, and ships the same way. */
export type Circuit = TreeCircuit | "payout"

interface CircuitPaths {
  /** Directory under `packages/contracts/circuits`, because they do not share one. */
  dir: string
  bundled: string
  compiled: string
  archived: string
}

/** Bundled name, the path `nargo compile` writes, and the committed copy. */
export const CIRCUITS: Record<Circuit, CircuitPaths> = {
  leaf: {
    dir: "invoiceTree",
    bundled: "circuits/invoice_leaf.json",
    compiled: "leaf/target/invoice_leaf.json",
    archived: "artifacts/invoice_leaf.json.gz",
  },
  leafFinal: {
    dir: "invoiceTree",
    bundled: "circuits/invoice_leaf_final.json",
    compiled: "leaf_final/target/invoice_leaf_final.json",
    archived: "artifacts/invoice_leaf_final.json.gz",
  },
  leafB64: {
    dir: "invoiceTree",
    bundled: "circuits/invoice_leaf_b64.json",
    compiled: "leaf_b64/target/invoice_leaf_b64.json",
    archived: "artifacts/invoice_leaf_b64.json.gz",
  },
  payout: {
    dir: "duePayoutAttest",
    bundled: "circuits/duePayoutAttest.json",
    compiled: "target/duePayoutAttest.json",
    archived: "artifacts/duePayoutAttest.json.gz",
  },
}

/** The leaves alone, for the callers that only ever prove a body. */
export const TREE_CIRCUITS: Record<TreeCircuit, CircuitPaths> = {
  leaf: CIRCUITS.leaf,
  leafFinal: CIRCUITS.leafFinal,
  leafB64: CIRCUITS.leafB64,
}

export interface CircuitBytes {
  json: Buffer
  /** Which of the two answered, so a build can say what it shipped. */
  from: "compiled" | "archived"
  path: string
}

/**
 * The circuit's JSON, or null when neither a compiled nor an archived copy is there.
 *
 * `circuitsDir` is the directory the circuits sit under, not one circuit's own: they do not share a
 * root, so each entry names its own.
 */
export function readCircuit(circuitsDir: string, circuit: Circuit): CircuitBytes | null {
  const { dir, compiled, archived } = CIRCUITS[circuit]
  const at = (relative: string) => `${circuitsDir.replace(/\/?$/, "/")}${dir}/${relative}`

  if (existsSync(at(compiled))) {
    return { json: readFileSync(at(compiled)), from: "compiled", path: at(compiled) }
  }
  if (existsSync(at(archived))) {
    return { json: gunzipSync(readFileSync(at(archived))), from: "archived", path: at(archived) }
  }
  return null
}
