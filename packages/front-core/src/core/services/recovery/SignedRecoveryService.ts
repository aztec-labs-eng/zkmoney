/**
 * SignedRecoveryService — Build EIP-712 signatures authorising a third
 * party to call `StealthDeposit.recoverWithSig(...)` and pull stuck
 * (non-bridge) assets out of a stealth deposit contract.
 *
 * What this service does NOT do:
 *   - Submit the resulting tx to L1. The relayer (or any caller) does that.
 *   - Choose `expectedNonce`. The caller reads it off-chain from
 *     `StealthDeposit.nonce()` and increments by one. The contract verifies.
 *   - Manage the user's base recovery secret. That's owned by the wallet
 *     (mobile platform adapter / web-side secret-store) and passed in.
 *
 * Layering: this lives in front-core because the only deps are pure
 * crypto + the StealthDeposit ABI. No React Native or browser APIs.
 *
 * Per-deposit recovery keys are derived deterministically as:
 *   recoveryPrivateKey = baseRecoveryPrivateKey * (nonce + 2) mod n
 * matching `deriveRecoveryPrivateKey` in @obsidion/l1-bridge. `nonce` here
 * is the gateway's per-resolution scalar index that was used to derive the
 * deposit address — NOT the StealthDeposit's per-contract `recoverWithSig`
 * counter.
 */

import {
  deriveRecoveryPrivateKey,
  signRecover,
  recoverTypedDataHash,
  RECOVER_ETH_ASSET,
  type RecoverSigParams,
} from "@obsidion/l1-bridge"
import type { Address, Hex } from "viem"

/**
 * Inputs to produce a recovery signature for a single stuck asset on a
 * specific StealthDeposit contract.
 */
export interface SignRecoveryForDepositParams {
  /**
   * Base recovery scalar derived once per user from the master secret
   * (see `deriveBaseRecoveryKeys` in @obsidion/l1-bridge). The wallet
   * loads this from secure storage; it never leaves the device.
   */
  baseRecoveryPrivateKey: bigint
  /**
   * Per-resolution scalar index used by the gateway to derive the
   * per-deposit `recoveryAddress`. The user (and only the user) can
   * derive the matching private key from `baseRecoveryPrivateKey`.
   */
  resolutionNonce: bigint
  /** Deployed StealthDeposit contract address. */
  contractAddress: Address
  /** L1 chain id the contract was deployed to. */
  chainId: bigint
  /** Asset to recover. Use `RECOVER_ETH_ASSET` (= zero address) for ETH. */
  asset: Address
  /** Amount of `asset` to send (raw token units). */
  amount: bigint
  /** Destination address for the recovered funds. */
  destination: Address
  /**
   * Expected next nonce on the deposit contract — the on-chain
   * `nonce()` value + 1. The contract verifies and bumps atomically;
   * a stale value will revert with `BadNonce`.
   */
  expectedNonce: bigint
}

/**
 * A signed recovery authorisation, ready for any submitter to broadcast.
 */
export interface SignedRecovery {
  /** Hex-encoded 65-byte secp256k1 signature (r || s || v). */
  signature: Hex
  /** The EIP-712 digest that was signed. Useful for parity assertions. */
  digest: Hex
  /** Address derived from the per-deposit private key — must match the
   *  contract's `recoveryAddress` for the signature to be accepted. */
  recoveryAddress: Address
  /** Echo of the (asset, amount, destination, expectedNonce) tuple the
   *  signature commits to, so the submitter can pass identical args
   *  to `recoverWithSig`. */
  message: Pick<RecoverSigParams, "asset" | "amount" | "destination" | "expectedNonce">
}

/**
 * SignedRecoveryService — small composition of `deriveRecoveryPrivateKey`
 * and `signRecover`. Stateless; instantiate once per app or call statically.
 */
export class SignedRecoveryService {
  /** ETH sentinel re-export so consumers don't have to import l1-bridge. */
  static readonly ETH_ASSET = RECOVER_ETH_ASSET

  /**
   * Produce an EIP-712 signature byte-for-byte compatible with
   * `StealthDeposit.recoverWithSig(...)`. Pure function: no I/O, no
   * key persistence, no on-chain reads.
   */
  signForDeposit(params: SignRecoveryForDepositParams): SignedRecovery {
    if (params.amount < 0n) throw new Error("amount must be non-negative")
    if (params.expectedNonce < 1n) {
      // Constructor sweep takes nonce 0 unconditionally; the first
      // recoverWithSig must therefore commit to nonce 1+ on a fresh
      // contract. Validate this up-front so a misaligned caller fails
      // before paying gas for a guaranteed `BadNonce` revert.
      throw new Error("expectedNonce must be >= 1 (constructor sweep consumes nonce 0)")
    }

    const recoveryPrivateKey = deriveRecoveryPrivateKey(
      params.baseRecoveryPrivateKey,
      params.resolutionNonce,
    )

    const recoverParams: RecoverSigParams = {
      contractAddress: params.contractAddress,
      chainId: params.chainId,
      asset: params.asset,
      amount: params.amount,
      destination: params.destination,
      expectedNonce: params.expectedNonce,
    }

    const signature = signRecover(recoveryPrivateKey, recoverParams)
    const digest = recoverTypedDataHash(recoverParams)
    const recoveryAddress = addressFromPrivateKey(recoveryPrivateKey)

    return {
      signature,
      digest,
      recoveryAddress,
      message: {
        asset: params.asset,
        amount: params.amount,
        destination: params.destination,
        expectedNonce: params.expectedNonce,
      },
    }
  }
}

// ── Internal ─────────────────────────────────────────────────────────────────

import { secp256k1 } from "@noble/curves/secp256k1"
import { getAddress, keccak256, toHex } from "viem"

/**
 * Derive the Ethereum address for a raw secp256k1 scalar. Used to surface
 * the per-deposit `recoveryAddress` so submitters can sanity-check that
 * it matches the contract's on-chain `recoveryAddress()` before paying gas.
 */
function addressFromPrivateKey(privateKey: bigint): Address {
  const pub = secp256k1.getPublicKey(privateKey, false) // uncompressed (65 bytes, leading 0x04)
  const hash = keccak256(toHex(pub.slice(1)))
  return getAddress(`0x${hash.slice(-40)}`)
}
