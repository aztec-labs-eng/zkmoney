/**
 * Where the compiled circuits come from.
 *
 * They ship as extension assets and are fetched from the extension's own origin — MV3 forbids
 * remote code, and a circuit fetched from a server is a circuit the server chooses. The escrow
 * admits the vk hashes of THESE files, so a swapped artifact is a proof that verifies against
 * nothing.
 *
 * They are large: the interior leaf's JSON is 9.5 MB and the final leaf's 18.7 MB at the classifier
 * lane's current sweep. Each is fetched once per document and held, because an eleven-chunk body
 * would otherwise refetch the same two files eleven times.
 */

import type { PayoutArtifact } from "../pay/payoutProof"
import type { CircuitId } from "./tree/port"
import type { CompiledCircuit, CircuitSource } from "./tree/bbPort"

/** What to do about it. The build copies these out of the circuits' own `target/`, and skips any
 *  that were never compiled. */
const COMPILE = "run pnpm build:circuits then pnpm build:extension, from the repo root"

const FILES: Record<CircuitId, string> = {
  leaf: "circuits/invoice_leaf.json",
  leafFinal: "circuits/invoice_leaf_final.json",
  leafB64: "circuits/invoice_leaf_b64.json",
  leafB64Bound: "circuits/invoice_leaf_b64_bound.json",
  leafBound: "circuits/invoice_leaf_bound.json",
  leafFinalBound: "circuits/invoice_leaf_final_bound.json",
  leafB64BoundV2: "circuits/invoice_leaf_b64_bound_v2.json",
  bodyNode: "circuits/invoice_body_node.json",
  inflate: "circuits/inflate.json",
  pageFigures: "circuits/page_figures.json",
  pageNode: "circuits/page_node.json",
  objectsFile: "circuits/objects_file.json",
  objectsXref: "circuits/objects_xref.json",
  objectsOpen: "circuits/objects_open.json",
  objectsVisit: "circuits/objects_visit.json",
  objectsDraws: "circuits/objects_draws.json",
  objectsFont: "circuits/objects_font.json",
  objectsNode: "circuits/objects_node.json",
  objects: "circuits/objects.json",
}

/** Extension-relative in an extension page; document-relative anywhere else, so a plain http harness works. */
function locate(file: string): string {
  const runtime = (globalThis as { chrome?: { runtime?: { getURL?: (p: string) => string } } })
    .chrome
  return runtime?.runtime?.getURL?.(file) ?? new URL(file, document.baseURI).toString()
}

export function bundledArtifacts(): CircuitSource {
  const held = new Map<CircuitId, Promise<CompiledCircuit>>()
  return (circuit) => {
    const existing = held.get(circuit)
    if (existing) return existing
    const loading = fetch(locate(FILES[circuit]))
      // An extension URL that is not in the package does not 404: the fetch rejects outright, with
      // a message naming neither the file nor why it is absent. That is the ordinary case for a
      // build made before the circuits were compiled, so it is the one worth naming.
      .catch(() => {
        throw new Error(`${FILES[circuit]} is not in this build — ${COMPILE}`)
      })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`${FILES[circuit]} is not bundled (${response.status}) — ${COMPILE}`)
        }
        return (await response.json()) as CompiledCircuit
      })
    held.set(circuit, loading)
    return loading
  }
}

/** The payout circuit. Not a leaf, so it is fetched on its own rather than through the leaf cache. */
const PAYOUT_FILE = "circuits/payoutAttest.json"

let payout: Promise<PayoutArtifact> | undefined

export function bundledPayoutArtifact(): Promise<PayoutArtifact> {
  payout ??= fetch(locate(PAYOUT_FILE))
    .catch(() => {
      throw new Error(`${PAYOUT_FILE} is not in this build — ${COMPILE}`)
    })
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`${PAYOUT_FILE} is not bundled (${response.status}) — ${COMPILE}`)
      }
      return (await response.json()) as PayoutArtifact
    })
  return payout
}
