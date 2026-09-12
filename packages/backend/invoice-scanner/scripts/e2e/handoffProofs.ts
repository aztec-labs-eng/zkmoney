/**
 * The two proofs a pay page makes, made here instead.
 *
 * Both are REAL: the leaves run through the same `proveInvoice` pipeline the extension's proving
 * document runs, and the payout half through the same `provePayout` the page calls, against the
 * circuits committed beside their sources. Nothing in this file computes a claim itself — a
 * stand-in would be refused by the escrow, which verifies each proof in circuit.
 *
 * The circuits are read from `packages/contracts/circuits`, compiled copy first and the committed
 * gzipped one otherwise, which is what `readCircuit` decides.
 */

import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { readCircuit } from "../../../../mail-extension/circuitSource.js"
import { readBridgeWebhook, type PayoutDestination } from "../../../../mail-extension/src/pay/bridgeWebhook.js"
import { provePayout, type PayoutArtifact } from "../../../../mail-extension/src/pay/payoutProof.js"
import { proveInvoice } from "../../../../mail-extension/src/prove/pipeline.js"
import { toPublicInputs } from "../../../../mail-extension/src/prove/tree/claim.js"
import { createNodePort } from "../../../../mail-extension/src/prove/tree/nodePort.js"

const CIRCUITS = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../../contracts/circuits")

/** `InvoiceProofBody`, as `settle` and `handoff` take it. */
export interface InvoiceProofBody {
  raw: string
  leaves: { publicInputs: string[]; proofFields: string[] }[]
  keys: Record<"leaf" | "leafFinal" | "leafB64", { fields: string[]; hash: string }>
}

export interface PayoutProofBody {
  publicInputs: string[]
  proofFields: string[]
  vk: { fields: string[]; hash: string }
}

export interface ProvedInvoice {
  proof: InvoiceProofBody
  leafCount: number
  bodyDigest: string
  ms: number
  /** Which copy of each circuit answered, so a run can say what it proved against. */
  from: string
}

/**
 * The body leaves. `body` is the canonicalised bytes the DKIM signature covers and `headers` the
 * delivered header block — the From domain a leaf points at comes out of it.
 */
export async function proveInvoiceLeaves(args: {
  raw: Uint8Array
  body: Uint8Array
  headers: string
  threads?: number
  onProgress?: (done: number, total: number, stage: string) => void
}): Promise<ProvedInvoice> {
  const started = Date.now()
  const port = await createNodePort({ ...(args.threads ? { threads: args.threads } : {}) })
  try {
    const proved = await proveInvoice(args.body, args.headers, port, {
      onProgress: (p) => args.onProgress?.(p.done, p.total, p.stage),
    })
    const found = readCircuit(CIRCUITS, "leafFinal")
    return {
      proof: {
        raw: Buffer.from(args.raw).toString("base64"),
        leaves: proved.leaves.map((leaf) => ({
          publicInputs: toPublicInputs(leaf.claim),
          proofFields: leaf.proofFields,
        })),
        keys: proved.keys,
      },
      leafCount: proved.leaves.length,
      bodyDigest: proved.bodyDigest,
      ms: Date.now() - started,
      from: found?.from ?? "unknown",
    }
  } finally {
    await port.dispose()
  }
}

export interface ProvedPayout {
  proof: PayoutProofBody
  /** What the circuit published, for the run to report rather than restate. */
  statement: {
    bridgeKeyHash: bigint
    ibanHash: bigint
    commitment: bigint
    destinationMinor: bigint
    destinationCurrency: string
    sourceAmount: bigint
    depositAddress: string
  }
  ms: number
  from: string
}

/** Bridge's signed delivery, proved. The signature is verified inside the circuit. */
export async function provePayoutAttestation(args: {
  rawBody: string
  /** `t=<ms>,v0=<base64>`, as the webhook header carries it. */
  signature: string
  publicKeyPem: string
  intentId: string
  destination: PayoutDestination
}): Promise<ProvedPayout> {
  const started = Date.now()
  const found = readCircuit(CIRCUITS, "payout")
  if (!found) throw new Error(`no payout circuit under ${CIRCUITS}`)
  const artifact = JSON.parse(found.json.toString("utf8")) as PayoutArtifact

  const witness = await readBridgeWebhook({
    webhook: { rawBody: args.rawBody, signature: args.signature },
    publicKeyPem: args.publicKeyPem,
    intentId: args.intentId,
    destination: args.destination,
  })
  const proof = await provePayout(artifact, witness)
  return {
    proof: { publicInputs: proof.publicInputs, proofFields: proof.proofFields, vk: proof.vk },
    statement: {
      bridgeKeyHash: proof.bridgeKeyHash,
      ibanHash: proof.ibanHash,
      commitment: proof.commitment,
      destinationMinor: proof.destinationMinor,
      destinationCurrency: proof.destinationCurrency,
      sourceAmount: proof.sourceAmount,
      depositAddress: witness.publicInputs.depositAddress,
    },
    ms: Date.now() - started,
    from: found.from,
  }
}
