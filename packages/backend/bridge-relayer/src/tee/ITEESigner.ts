/**
 * TEE signer abstraction used by L2Claimer (note attestation), TokenBridgeService
 * (withdraw + transfer attestation), and L1Withdrawer (withdrawal finalization ECDSA).
 *
 * Wraps oxide's `TeeSigner` interface from `@oxide/oxide-lib/types.js` plus the
 * side data we need: the active `PortalContext` (the L1 portal + L2 portal
 * identities the signer is bound to). The underlying `TeeSigner` exposes
 * `publicKey: SecpPublicKey`, `ethAddress: EthAddress`, and `encryptionPublicKey:
 * P256PublicKey` directly — the wallet inherits those rather than re-declaring
 * them.
 *
 * Two implementations:
 *   - `LocalTEESignerClient` — in-process secp256k1 keypair, used for sandbox
 *     + testnet. Key comes from `TEE_SECP_SK` env var.
 *   - `RemoteTEESignerClient` — HTTP enclave client. Connects to an
 *     enclave-attested signer at the URL resolved from oxide's env-registry
 *     manifest tuple (the enclave IP rolls on every oxide redeploy).
 */

import type { PortalContext, TeeSigner } from "@oxide/oxide-lib/types.js"

export interface ITEESigner extends TeeSigner {
  /** L1 portal + L2 portal identities the signer is currently bound to. */
  readonly portalContext: PortalContext

  /** Return a new signer with the same key material but a different portal context.
   *  Used when the same TEE serves multiple portal deployments. */
  withPortalContext(portalContext: PortalContext): ITEESigner
}
