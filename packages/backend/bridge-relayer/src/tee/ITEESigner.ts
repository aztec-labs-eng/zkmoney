/**
 * TEE signer abstraction used by L2Claimer (note attestation), TokenBridgeService
 * (withdraw + transfer attestation), and L1Withdrawer (exit finalization ECDSA).
 *
 * Wraps oxide's `TeeSigner` interface from `@oxide/oxide-lib/types.js` plus the
 * side data we need: the P-256 encryption public key published in `user_data`,
 * and the active `BridgeContext` (the L1 portal + L2 bridge identities the
 * signer is bound to). The underlying `TeeSigner` exposes `publicKey:
 * SecpPublicKey` and `ethAddress: EthAddress` directly — the wallet inherits
 * those rather than re-declaring them.
 *
 * Two implementations:
 *   - `LocalTEESignerClient` — in-process secp256k1 keypair, used for sandbox
 *     + testnet. Key comes from `TEE_SECP_SK` env var.
 *   - `RemoteTEESignerClient` — HTTP enclave client. Connects to an
 *     enclave-attested signer at `TEE_ENCLAVE_HTTP_URL`.
 */

import type { BridgeContext, TeeSigner } from "@oxide/oxide-lib/types.js"

export interface ITEESigner extends TeeSigner {
  /** L1 portal + L2 bridge identities the signer is currently bound to. */
  readonly bridgeContext: BridgeContext

  /** Return a new signer with the same key material but a different bridge context.
   *  Used when the same TEE serves multiple bridge deployments. */
  withBridgeContext(bridgeContext: BridgeContext): ITEESigner
}
