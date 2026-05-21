/**
 * In-process TEE signer. Holds a Grumpkin scalar (for L2 note + exit attestation)
 * and a secp256k1 scalar (for L1 `_teeSignature` ECDSA over the final digest).
 *
 * Keys come from env vars:
 *   TEE_GRUMPKIN_SK — 32-byte hex, used to derive the Grumpkin pubkey registered
 *                    on L2 via `consume_signer_registration`.
 *   TEE_SECP_SK    — 32-byte hex, drives the secp256k1 signer whose eth address
 *                    is the on-L1 `tee` arg in `registerTee`.
 *
 * Or call {@link LocalTEESignerClient.ephemeral} for tests — generates fresh keys
 * (oxide's `LocalTeeSigner.random`). No on-disk persistence; restart re-registers.
 *
 * This is the only signer impl wired in for sandbox + testnet today.
 * `RemoteTEESignerClient` is a stub pending real HTTP enclave plumbing.
 */

import { Buffer32 } from "@aztec/foundation/buffer"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { Secp256k1Signer } from "@aztec/foundation/crypto/secp256k1-signer"

import { LocalTeeSigner } from "@oxide/tee/signer.js"
import { deriveGrumpkinPublicKey } from "@oxide/tee/grumpkin_schnorr.js"
import type { BridgeContext } from "@oxide/tee/types.js"

import type { ITEESigner } from "./ITEESigner.js"

function parseHex32(hex: string, label: string): Buffer32 {
  const stripped = hex.startsWith("0x") ? hex.slice(2) : hex
  if (stripped.length !== 64) {
    throw new Error(`${label} must be 32 bytes hex (got ${stripped.length / 2})`)
  }
  return Buffer32.fromString(`0x${stripped}`)
}

export class LocalTEESignerClient implements ITEESigner {
  /** Delegate: oxide's signer owns the Grumpkin Schnorr + ECDSA crypto. */
  private readonly inner: LocalTeeSigner

  private constructor(inner: LocalTeeSigner) {
    this.inner = inner
  }

  /** Construct from env vars. Throws if either key is missing or malformed. */
  static async fromEnv(
    bridgeContext: BridgeContext,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<LocalTEESignerClient> {
    const grumpkinHex = env.TEE_GRUMPKIN_SK
    const secpHex = env.TEE_SECP_SK
    if (!grumpkinHex) {
      throw new Error("TEE_GRUMPKIN_SK missing — set 32-byte hex or use LocalTEESignerClient.ephemeral for tests")
    }
    if (!secpHex) {
      throw new Error("TEE_SECP_SK missing — set 32-byte hex or use LocalTEESignerClient.ephemeral for tests")
    }
    const grumpkinSk = GrumpkinScalar.fromString(grumpkinHex.startsWith("0x") ? grumpkinHex : `0x${grumpkinHex}`)
    const grumpkinPk = await deriveGrumpkinPublicKey(grumpkinSk)
    const secpSk = parseHex32(secpHex, "TEE_SECP_SK")
    const ecdsa = new Secp256k1Signer(secpSk)
    const inner = new LocalTeeSigner(grumpkinSk, grumpkinPk, ecdsa, bridgeContext)
    return new LocalTEESignerClient(inner)
  }

  /** Fresh in-memory keys. Sandbox tests only. */
  static async ephemeral(bridgeContext: BridgeContext): Promise<LocalTEESignerClient> {
    return new LocalTEESignerClient(await LocalTeeSigner.random(bridgeContext))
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
    return (this.inner as unknown as { bridgeContext: BridgeContext }).bridgeContext
  }

  withBridgeContext(bridgeContext: BridgeContext): LocalTEESignerClient {
    return new LocalTEESignerClient(this.inner.withBridgeContext(bridgeContext))
  }

  // Delegate every oxide TeeSigner method through the inner signer.
  signTokenOperation: LocalTeeSigner["signTokenOperation"] = (...args) =>
    this.inner.signTokenOperation(...args)
  signExitFinalization: LocalTeeSigner["signExitFinalization"] = (...args) =>
    this.inner.signExitFinalization(...args)
  signFrozenNotesEscapeDoorFinalization: LocalTeeSigner["signFrozenNotesEscapeDoorFinalization"] =
    (...args) => this.inner.signFrozenNotesEscapeDoorFinalization(...args)
  signFrozenMessageEscapeDoorFinalization: LocalTeeSigner["signFrozenMessageEscapeDoorFinalization"] =
    (...args) => this.inner.signFrozenMessageEscapeDoorFinalization(...args)
}
