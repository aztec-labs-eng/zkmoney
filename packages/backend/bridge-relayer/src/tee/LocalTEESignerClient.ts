/**
 * In-process TEE signer. Holds a single secp256k1 private key that drives both
 * L2 attestation (via `consume_signer_registration` with the secp256k1 pubkey)
 * and L1 `_teeSignature` ECDSA over the final digest. The enclave dropped
 * Grumpkin Schnorr signing in oxide commit 38f4ee0 — only secp256k1 remains.
 *
 * Keys come from env vars:
 *   TEE_SECP_SK — 32-byte hex, drives the secp256k1 signer whose eth address
 *                 derives from the pubkey on-chain in `TEEPortal.registerTee`.
 *
 * Or call {@link LocalTEESignerClient.ephemeral} for tests — generates a fresh
 * key (oxide's `LocalTeeSigner.random`). No on-disk persistence; restart
 * re-registers.
 *
 * This is the only signer impl wired in for sandbox today. Testnet uses
 * `RemoteTEESignerClient` against an enclave-attested signer.
 */

import { Buffer32 } from "@aztec/foundation/buffer"

import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
// v5 renamed BridgeContext → PortalContext; obsidion keeps `bridgeContext` as the
// consumer-facing name but binds the same underlying (l1Portal, l2Portal, rollupVersion).
import type { PortalContext as BridgeContext } from "@oxide/oxide-lib/types.js"

import type { ITEESigner } from "./ITEESigner.js"

function parseHex32(hex: string, label: string): Buffer32 {
  const stripped = hex.startsWith("0x") ? hex.slice(2) : hex
  if (stripped.length !== 64) {
    throw new Error(`${label} must be 32 bytes hex (got ${stripped.length / 2})`)
  }
  return Buffer32.fromString(`0x${stripped}`)
}

export class LocalTEESignerClient implements ITEESigner {
  /** Delegate: oxide's signer owns the secp256k1 crypto. */
  private readonly inner: LocalTeeSigner

  private constructor(inner: LocalTeeSigner) {
    this.inner = inner
  }

  /** Construct from env vars. Throws if `TEE_SECP_SK` is missing or malformed.
   *  Logs a deprecation warning if the obsolete `TEE_GRUMPKIN_SK` is still set
   *  in the environment (it became dead code when the enclave dropped Grumpkin
   *  Schnorr; stale `.env` files + CI secrets are operationally confusing if
   *  silently ignored). */
  static async fromEnv(
    bridgeContext: BridgeContext,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<LocalTEESignerClient> {
    if (env.TEE_GRUMPKIN_SK) {
      // eslint-disable-next-line no-console
      console.warn(
        "[LocalTEESignerClient] TEE_GRUMPKIN_SK is set but no longer used — " +
          "the enclave dropped Grumpkin Schnorr signing (oxide commit 38f4ee0). " +
          "Remove this env var from your .env / secrets.",
      )
    }
    const secpHex = env.TEE_SECP_SK
    if (!secpHex) {
      throw new Error(
        "TEE_SECP_SK missing — set 32-byte hex or use LocalTEESignerClient.ephemeral for tests",
      )
    }
    const secpSk = parseHex32(secpHex, "TEE_SECP_SK")
    return new LocalTEESignerClient(new LocalTeeSigner(secpSk, bridgeContext))
  }

  /** Fresh in-memory key. Sandbox tests only. */
  static ephemeral(bridgeContext: BridgeContext): LocalTEESignerClient {
    return new LocalTEESignerClient(LocalTeeSigner.random(bridgeContext))
  }

  get publicKey() {
    return this.inner.publicKey
  }
  get ethAddress() {
    return this.inner.ethAddress
  }
  get encryptionPublicKey() {
    return this.inner.encryptionPublicKey
  }
  get tokenAddress() {
    return this.inner.tokenAddress
  }
  get bridgeContext(): BridgeContext {
    return (this.inner as unknown as { portalContext: BridgeContext }).portalContext
  }

  withBridgeContext(bridgeContext: BridgeContext): LocalTEESignerClient {
    return new LocalTEESignerClient(this.inner.withPortalContext(bridgeContext))
  }

  // Delegate every oxide TeeSigner method through the inner signer.
  signTokenOperation: LocalTeeSigner["signTokenOperation"] = (...args) =>
    this.inner.signTokenOperation(...args)
  signWithdrawalFinalization: LocalTeeSigner["signWithdrawalFinalization"] = (...args) =>
    this.inner.signWithdrawalFinalization(...args)
  signFrozenNotesRefundFinalization: LocalTeeSigner["signFrozenNotesRefundFinalization"] = (
    ...args
  ) => this.inner.signFrozenNotesRefundFinalization(...args)
  signFrozenDepositRefundFinalization: LocalTeeSigner["signFrozenDepositRefundFinalization"] = (
    ...args
  ) => this.inner.signFrozenDepositRefundFinalization(...args)
  signUnprocessedDepositRefundFinalization: LocalTeeSigner["signUnprocessedDepositRefundFinalization"] =
    (...args) => this.inner.signUnprocessedDepositRefundFinalization(...args)
}
