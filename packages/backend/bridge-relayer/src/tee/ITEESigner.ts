/**
 * TEE signer abstraction used by L2Claimer (note attestation), TokenBridgeService
 * (withdraw + transfer attestation), and L1Withdrawer (exit finalization ECDSA).
 *
 * Wraps oxide's `TeeSigner` interface from `@oxide/oxide-lib/types.js` plus the
 * side data we need: the X25519 encryption public key published in `user_data`,
 * and the active `BridgeContext` (the L1 portal + L2 bridge identities the
 * signer is bound to). The underlying `TeeSigner` exposes `publicKey:
 * SecpPublicKey` and `ethAddress: EthAddress` directly — the wallet inherits
 * those rather than re-declaring them.
 *
 * Two implementations:
 *   - `LocalTEESignerClient` — in-process secp256k1 keypair, used for sandbox
 *     + testnet. Key comes from `TEE_SECP_SK` env var.
 *   - `RemoteTEESignerClient` — HTTP enclave client. Connects to an
 *     enclave-attested signer at the URL resolved from oxide's env-registry
 *     manifest tuple (the enclave IP rolls on every oxide redeploy).
 */

import type { Buffer32 } from "@aztec/foundation/buffer"

import type { BridgeContext, TeeSigner } from "@oxide/oxide-lib/types.js"

export interface ITEESigner extends TeeSigner {
  /** Curve25519 public key published in `user_data` and recorded in `TEEAdded`.
   *  `LocalTEESignerClient` returns `Buffer32.ZERO` (no encryption keypair in
   *  process); the remote enclave returns the real value. */
  readonly encryptionPublicKey: Buffer32
  /** L1 portal + L2 bridge identities the signer is currently bound to. */
  readonly bridgeContext: BridgeContext

  /** Return a new signer with the same key material but a different bridge context.
   *  Used when the same TEE serves multiple bridge deployments. */
  withBridgeContext(bridgeContext: BridgeContext): ITEESigner
}
