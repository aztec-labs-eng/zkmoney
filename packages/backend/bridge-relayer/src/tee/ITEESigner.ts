/**
 * TEE signer abstraction used by L2Claimer (note attestation), TokenBridgeService
 * (withdraw + transfer attestation), and L1Withdrawer (exit finalization ECDSA).
 *
 * Wraps oxide's `TeeSigner` interface from `@oxide/tee/types.js` plus the side
 * data Phase 4 needs: the eth address that gets registered on L1, the X25519
 * encryption public key published in `user_data`, and the active `BridgeContext`
 * (the L1 portal + L2 bridge identities the signer is bound to).
 *
 * Two implementations:
 *   - `LocalTEESignerClient` — in-process Grumpkin keypair + secp256k1 ECDSA,
 *     used for sandbox + testnet. Keys come from env vars.
 *   - `RemoteTEESignerClient` — HTTP enclave client. Stubbed pending a real
 *     attestation endpoint.
 */

import type { EthAddress } from "@aztec/foundation/eth-address"
import type { Buffer32 } from "@aztec/foundation/buffer"
import type { Point } from "@aztec/foundation/curves/grumpkin"

import type { BridgeContext, TeeSigner } from "@oxide/tee/types.js"

export interface ITEESigner extends TeeSigner {
  /** Grumpkin public key registered on L2 via `consume_signer_registration`. */
  readonly publicKey: Point
  /** Eth-address counterpart used as the on-L1 `tee` argument in `registerTee` and
   *  recovered from `_teeSignature` during `TEEPortal.withdraw`. */
  readonly ethAddress: EthAddress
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
