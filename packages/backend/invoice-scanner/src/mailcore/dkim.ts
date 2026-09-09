/**
 * DKIM verification and inbound-gateway repair, in `@obsidion/mail-core`.
 *
 * The implementation moved to that package so the browser extension runs the same verifier rather
 * than a second one. This file is the import path this service and its tests already use.
 */

export {
  aligned,
  bodyHash,
  canonicaliseBody,
  publicKey,
  repairCandidates,
  signatures,
  signedBody,
  verify,
  type Repair,
  type Signature,
  type VerifyResult,
} from "@obsidion/mail-core/node"
