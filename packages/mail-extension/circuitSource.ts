/**
 * Where the compiled invoice tree comes from, for the build and for the node proving tests.
 *
 * Two places, in order: `target/`, which `nargo compile` writes, and a gzipped copy committed
 * beside the circuits. The compiled one wins when it exists, so a machine that just recompiled
 * proves what it compiled. The archive is what makes a checkout without a matching nargo — or
 * without nargo at all — able to build an extension that proves.
 *
 * They are committed gzipped because the bytecode is already gzipped base64 inside the JSON: the
 * archive is 27 MB against 45 MB unpacked, and it is one file per circuit rather than a container
 * this would have to learn to read.
 */

import { existsSync, readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"

export type TreeCircuit = "leaf" | "leafFinal" | "node" | "root"

/** Bundled name, the path `nargo compile` writes, and the committed copy. */
export const TREE_CIRCUITS: Record<
  TreeCircuit,
  { bundled: string; compiled: string; archived: string }
> = {
  leaf: {
    bundled: "circuits/invoice_leaf.json",
    compiled: "leaf/target/invoice_leaf.json",
    archived: "artifacts/invoice_leaf.json.gz",
  },
  leafFinal: {
    bundled: "circuits/invoice_leaf_final.json",
    compiled: "leaf_final/target/invoice_leaf_final.json",
    archived: "artifacts/invoice_leaf_final.json.gz",
  },
  node: {
    bundled: "circuits/invoice_node.json",
    compiled: "node/target/invoice_node.json",
    archived: "artifacts/invoice_node.json.gz",
  },
  root: {
    bundled: "circuits/invoice_root.json",
    compiled: "root/target/invoice_root.json",
    archived: "artifacts/invoice_root.json.gz",
  },
}

export interface CircuitBytes {
  json: Buffer
  /** Which of the two answered, so a build can say what it shipped. */
  from: "compiled" | "archived"
  path: string
}

/** The circuit's JSON, or null when neither a compiled nor an archived copy is there. */
export function readCircuit(treeDir: string, circuit: TreeCircuit): CircuitBytes | null {
  const { compiled, archived } = TREE_CIRCUITS[circuit]
  const at = (relative: string) => `${treeDir.replace(/\/?$/, "/")}${relative}`

  if (existsSync(at(compiled))) {
    return { json: readFileSync(at(compiled)), from: "compiled", path: at(compiled) }
  }
  if (existsSync(at(archived))) {
    return { json: gunzipSync(readFileSync(at(archived))), from: "archived", path: at(archived) }
  }
  return null
}
