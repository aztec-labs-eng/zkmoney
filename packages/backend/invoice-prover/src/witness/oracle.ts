/**
 * The reference implementation, imported and never restated.
 *
 * `@obsidion/mail-core` is the specification this whole lane answers to: a working RFC 6376
 * verifier that currently passes fourteen real invoices, plus the classifier whose pick the circuit
 * must reproduce. Every one of those is re-exported here rather than reimplemented, so there is
 * exactly one DKIM verifier and one classifier in the repo and no way for the prover to drift from
 * the scanner's verdict.
 *
 * This file is the only place that names the package, which is the same seam
 * `circuits/zkEmail/test/vectors/generate.ts` uses to drive the reference.
 *
 * `signedPreimage` in `preimage.ts` is the single exception, and it says why.
 */

export {
  address,
  aligned,
  binaryToBytes,
  bodyHash,
  candidates,
  canonicaliseBody,
  canonicalizeBody,
  classify,
  decimal,
  domainOf,
  header,
  isVerifiedSender,
  parseCanonicalization,
  parseKeyRecord,
  publicKey,
  reference,
  repairCandidates,
  signatures,
  split,
  textParts,
  verify,
  verifyMessage,
  type Candidate,
  type KeyLookup,
  type Message,
  type Pick,
  type Repair,
  type Signature,
  type VerifyResult,
} from "@obsidion/mail-core/node"

export { poseidon2 } from "../../../invoice-scanner/src/pay/fields.js"

export { destinationHash, ibanHash } from "../../../invoice-scanner/src/pay/payoutAttestation.js"

export { payoutInBody, type PayoutHints } from "../../../invoice-scanner/src/pay/payoutDetails.js"
