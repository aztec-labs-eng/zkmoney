/**
 * The prover service boundary: what the extension sends to have a claim proved, and what comes
 * back.
 *
 * The circuit is the one from `docs/proposals/email-invoice-payments.md`. It re-verifies the DKIM
 * signature in zero knowledge, so the extension's own verdict is a precondition for asking, never
 * an input the prover trusts. Everything here is JSON-safe: field elements are hex, byte strings
 * are base64, and no `bigint` crosses the wire.
 */

import type { CurrencyCode } from "./money"

/** A BN254 field element, big-endian, `0x` and 64 hex digits. */
export type FieldHex = `0x${string}`

/** Standard base64, padded. */
export type Base64String = string

export type ProofCircuit = "dkim-invoice-claim"

/**
 * The circuit's public inputs, in circuit order. The extension and the contract must agree on this
 * list exactly: `claim` hardcodes the tuple at its `verify_proof_with_type` call site, so a
 * reordering here reaches nothing on chain rather than failing loudly.
 */
export const DKIM_CLAIM_PUBLIC_INPUTS = [
  "commitment",
  "challenge",
  "domain_hash",
  "key_hash",
  "now",
] as const

export interface DkimClaimPublicInputs {
  /** `commitment` — H("eip/commit", payee, invoice, salt). The escrow note's `hash`. */
  readonly commitment: FieldHex
  /** `challenge` — H("eip/challenge", link_id, claimer_address). Rides the Subject as base64url. */
  readonly challenge: FieldHex
  /** `domain_hash` — H("eip/payee", From domain, or the full address for a freemail sender). */
  readonly domainHash: FieldHex
  /** `key_hash` — the registry's entry for (`d=`, `s=`). Identifies the key, not the signature. */
  readonly keyHash: FieldHex
  /** `now` — unix seconds the circuit honours `x=` against. */
  readonly now: number
}

export interface ByteRange {
  readonly start: number
  readonly length: number
}

/**
 * Offsets into `signedHeaders`. The circuit parses at these positions rather than searching, and
 * asserts a header name only matches at a line start, so `X-From:` cannot pass as `From:`.
 */
export interface SignedHeaderOffsets {
  readonly fromField: ByteRange
  readonly fromDomain: ByteRange
  readonly subjectField: ByteRange
  readonly challenge: ByteRange
  /** The `d=` value inside the DKIM-Signature field, which alignment is checked over. */
  readonly signingDomain: ByteRange
}

/** What the commitment opens to. The payee learns these from the claim link. */
export interface InvoicePreimages {
  /** From domain, or the full address for a freemail sender. Lower case. */
  readonly payee: string
  readonly invoiceRef: string
  /** Minor units of `currency` as a decimal integer string, because `bigint` is not JSON. */
  readonly amountMinorUnits: string
  readonly currency: CurrencyCode
}

/** Private inputs. Never logged, never persisted, never sent anywhere but the prover. */
export interface DkimClaimWitness {
  /** The canonicalised signed header block, byte for byte as the signer hashed it. */
  readonly signedHeaders: Base64String
  /** `b=`, decoded. */
  readonly signature: Base64String
  /** RSA modulus, big-endian. RSA-2048 with exponent 65537 is the only shape the circuit takes. */
  readonly publicKeyModulus: Base64String
  readonly salt: FieldHex
  readonly preimages: InvoicePreimages
  readonly offsets: SignedHeaderOffsets
}

export interface ProofRequest {
  /** Idempotency key. A resubmitted request returns the same result rather than proving twice. */
  readonly requestId: string
  readonly circuit: ProofCircuit
  /** The verifying key the escrow binds. A prover holding a different one refuses. */
  readonly vkeyHash: FieldHex
  readonly publicInputs: DkimClaimPublicInputs
  readonly witness: DkimClaimWitness
}

/**
 * Why a prover refused to prove. Each is a circuit precondition that failed, so the answer is the
 * same however often it is asked; `failed` is for everything that is worth retrying.
 */
export type ProofRefusal =
  /** `d=` is not organizationally aligned with the From domain. */
  | "unaligned"
  /** An `l=` tag, so the body is only partly signed. */
  | "rejected-l-tag"
  /** `x=` had passed at `now`. */
  | "expired"
  /** Not RSA-2048 over sha256. */
  | "unsupported-algorithm"
  /** The registry has no key for (`d=`, `s=`). Old mail, not an attack. */
  | "selector-not-in-registry"
  /** `key_hash` does not match what the registry publishes for that selector. */
  | "key-mismatch"
  /** The signature does not verify over the headers given. */
  | "signature-mismatch"
  /** The Subject does not carry the challenge. */
  | "challenge-absent"
  /** The preimages do not open `commitment`. */
  | "commitment-mismatch"
  /** Offsets out of range, undecodable base64, a field element out of range. */
  | "malformed-witness"

export type ProofResult =
  | {
      readonly status: "proved"
      readonly requestId: string
      readonly circuit: ProofCircuit
      readonly vkeyHash: FieldHex
      readonly proof: Base64String
      /** Echoed back so the submitter binds the proof to inputs it checked itself. */
      readonly publicInputs: DkimClaimPublicInputs
      /** Unix seconds. */
      readonly provedAt: number
    }
  | {
      readonly status: "refused"
      readonly requestId: string
      readonly reason: ProofRefusal
      readonly detail: string
    }
  | {
      readonly status: "failed"
      readonly requestId: string
      readonly detail: string
      readonly retryable: boolean
    }
