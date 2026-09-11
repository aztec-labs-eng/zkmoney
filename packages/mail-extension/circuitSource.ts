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

/**
 * Every circuit the extension proves. The payout half, the inflate proof and the page leaf are not
 * leaves of the body tree, and ship the same way.
 */
export type Circuit =
  | TreeCircuit
  | "leafB64Bound"
  | "payout"
  | "inflate"
  | "pageFigures"
  | "pageNode"
  | "objectsFile"
  | "objectsOpen"
  | "objectsVisit"
  | "objectsDraws"
  | "objectsFont"
  | "objectsNode"
  | "objects"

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
  leafB64Bound: {
    dir: "invoiceTree",
    bundled: "circuits/invoice_leaf_b64_bound.json",
    compiled: "leaf_b64_bound/target/invoice_leaf_b64_bound.json",
    archived: "artifacts/invoice_leaf_b64_bound.json.gz",
  },
  payout: {
    dir: "payoutAttest",
    bundled: "circuits/payoutAttest.json",
    compiled: "target/payoutAttest.json",
    archived: "artifacts/payoutAttest.json.gz",
  },
  inflate: {
    dir: "inflate",
    bundled: "circuits/inflate.json",
    compiled: "bin/target/inflate_bin.json",
    archived: "artifacts/inflate.json.gz",
  },
  pageFigures: {
    dir: "pdfText",
    bundled: "circuits/page_figures.json",
    compiled: "page_figures/target/pdf_text_page_figures.json",
    archived: "artifacts/page_figures.json.gz",
  },
  pageNode: {
    dir: "invoiceTree",
    bundled: "circuits/page_node.json",
    compiled: "page_node/target/page_node.json",
    archived: "artifacts/page_node.json.gz",
  },
  objectsFile: {
    dir: "pdfText",
    bundled: "circuits/objects_file.json",
    compiled: "objects/file/target/objects_file.json",
    archived: "artifacts/objects_file.json.gz",
  },
  objectsOpen: {
    dir: "pdfText",
    bundled: "circuits/objects_open.json",
    compiled: "objects/open/target/objects_open.json",
    archived: "artifacts/objects_open.json.gz",
  },
  objectsVisit: {
    dir: "pdfText",
    bundled: "circuits/objects_visit.json",
    compiled: "objects/visit/target/objects_visit.json",
    archived: "artifacts/objects_visit.json.gz",
  },
  objectsDraws: {
    dir: "pdfText",
    bundled: "circuits/objects_draws.json",
    compiled: "objects/draws/target/objects_draws.json",
    archived: "artifacts/objects_draws.json.gz",
  },
  objectsFont: {
    dir: "pdfText",
    bundled: "circuits/objects_font.json",
    compiled: "objects/font/target/objects_font.json",
    archived: "artifacts/objects_font.json.gz",
  },
  objectsNode: {
    dir: "pdfText",
    bundled: "circuits/objects_node.json",
    compiled: "objects/node/target/objects_node.json",
    archived: "artifacts/objects_node.json.gz",
  },
  objects: {
    dir: "pdfText",
    bundled: "circuits/objects.json",
    compiled: "objects/root/target/objects.json",
    archived: "artifacts/objects.json.gz",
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
