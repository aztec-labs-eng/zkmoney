/**
 * The invoice half of an escrow deposit, rebuilt here from the signed message and the page's leaves.
 *
 * The page hands over its proof and the message it was made over, and nothing it states is used as
 * it stands: the signature is verified again, each leaf's claim is read back out of its own public
 * inputs, and every argument the escrow takes is rebuilt by the extension's builders
 * (`prove/tree/witness`). A proof of another invoice is refused before any transaction: its leaves
 * must hash the body this signature covers and name the payee the note is locked to. The amount is
 * the escrow's own pick, so a figure the row does not carry fails the deposit's simulation, which
 * sends nothing either.
 */

import { createHash } from "node:crypto"

import {
  binaryToBytes,
  canonicalizeBody,
  verifyMessage,
  type Canonicalization,
  type KeyLookup,
} from "@obsidion/mail-core"

import {
  assertRoundTrip,
  foldClaims,
  type RangeClaim,
} from "../../../../mail-extension/src/prove/tree/claim.js"
import { dkimKeyHashOf, modulusOf } from "../../../../mail-extension/src/prove/tree/dkim.js"
import type { LeafKeys } from "../../../../mail-extension/src/prove/tree/orchestrate.js"
import { planLeaves } from "../../../../mail-extension/src/prove/tree/plan.js"
import { payeeDomainHash } from "../../../../mail-extension/src/prove/tree/sender.js"
import {
  invoiceCapsules,
  invoiceDepositArgs,
  invoiceExtras,
  type InvoiceCapsule,
  type LeafProof,
} from "../../../../mail-extension/src/prove/tree/witness.js"

/** What the page sends: its leaves as the prover returned them, and the message they were made over. */
export interface InvoiceProofInput {
  /** The message as Gmail delivered it, base64. */
  raw: string
  leaves: { publicInputs: string[]; proofFields: string[] }[]
  keys: LeafKeys
}

/** `deposit_with_invoice`'s invoice arguments and capsules, and what the operator is asked to admit. */
export interface InvoiceWitness {
  now: number
  leafCount: number
  dkim: string[]
  candidates: string[]
  capsules: InvoiceCapsule[]
  /** `dkim_key_hash(d=, key)` of the key that signed. */
  dkimKeyHash: bigint
  signingDomain: string
  /** SHA-256 of the signed body, hex: what the leaves hashed and `bh=` names. */
  bodyDigest: string
}

/** The note lock for a payee domain: `invoice_dkim::payee_field`, as the leaves publish it. */
export const payeeLockFor = (domain: string): bigint => payeeDomainHash(domain)

/** The proof is not of this invoice. Nothing was sent. */
export class InvoiceProofRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = "InvoiceProofRefused"
  }
}

const refuse = (message: string): never => {
  throw new InvoiceProofRefused(message)
}

const digestHex = (digest: readonly [string, string]): string =>
  digest.map((half) => BigInt(half).toString(16).padStart(32, "0")).join("")

export async function buildInvoiceWitness(input: {
  proof: InvoiceProofInput
  /** The row's payee, from the sender this service verified when the invoice was filed. */
  payeeDomain: string
  /** The note lock: the commitment's payee field. */
  payeeLock: string
  /** Seconds on the L2 clock. */
  now: number
  lookupKey?: KeyLookup
}): Promise<InvoiceWitness> {
  const { proof, payeeDomain } = input
  const verification = await verifyMessage(
    new Uint8Array(Buffer.from(proof.raw, "base64")),
    input.lookupKey ? { lookupKey: input.lookupKey } : {},
  )
  const winner = verification.signatures.find((s) => s.outcome === verification.outcome)
  if (
    verification.outcome !== "verified-and-aligned" ||
    !verification.preimage ||
    verification.signedBody === null ||
    !winner?.signingDomain
  ) {
    return refuse(`the message does not verify: ${verification.outcome}, ${verification.reason}`)
  }
  if (verification.fromDomain?.toLowerCase() !== payeeDomain.toLowerCase()) {
    refuse(`the message is from ${verification.fromDomain}, the invoice's payee is ${payeeDomain}`)
  }

  const mode = (winner.tags?.canonicalization?.split("/")[1] ?? "simple") as Canonicalization
  const body = binaryToBytes(canonicalizeBody(verification.signedBody, mode))
  const plan = planLeaves(body)
  if (plan.chunks.length !== proof.leaves.length) {
    refuse(`the signed body takes ${plan.chunks.length} leaves, the proof carries ${proof.leaves.length}`)
  }

  const leaves: LeafProof[] = proof.leaves.map((leaf, i) => {
    try {
      return { claim: assertRoundTrip(leaf.publicInputs), proofFields: leaf.proofFields }
    } catch (error) {
      return refuse(`leaf ${i} does not publish a claim: ${String(error)}`)
    }
  })
  let whole: RangeClaim
  try {
    whole = foldClaims(leaves.map((leaf) => leaf.claim))
  } catch (error) {
    return refuse(`the leaves do not join: ${error instanceof Error ? error.message : String(error)}`)
  }

  const bodyDigest = createHash("sha256").update(body).digest("hex")
  if (digestHex(whole.bodyDigest) !== bodyDigest) {
    refuse("the leaves hash another body than the one this signature covers")
  }
  const payee = payeeDomainHash(payeeDomain)
  if (BigInt(whole.senderCommit) !== payee || BigInt(input.payeeLock) !== payee) {
    refuse(`the leaves do not name ${payeeDomain}, the payee the escrow is locked to`)
  }

  const extras = await invoiceExtras(verification.preimage, body, plan, whole, input.now)
  const args = invoiceDepositArgs(leaves, proof.keys, extras)
  return {
    now: input.now,
    leafCount: args.leaf_count as number,
    dkim: extras.dkim,
    candidates: extras.candidates,
    capsules: invoiceCapsules(leaves, proof.keys),
    dkimKeyHash: dkimKeyHashOf(winner.signingDomain, await modulusOf(verification.preimage.publicKey)),
    signingDomain: winner.signingDomain,
    bodyDigest,
  }
}
