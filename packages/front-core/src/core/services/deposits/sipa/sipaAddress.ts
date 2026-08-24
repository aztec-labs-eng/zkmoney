/**
 * Offline SIPA CREATE2 derivation — the recipient-side mirror of
 * `SIPAFactory.computeSIPA`
 * (`Clones.predictDeterministicAddressWithImmutableArgs(implementation, args, bytes32(0))`).
 * Primary-path load-bearing: computing the SIPA address from a discovered note's
 * shared-secret salt is what locates the L1 `Sweep` log that supplies the claim
 * inputs.
 *
 * Generic-intent model (docs/proposals/sipa-intents.md): a SIPA commits to
 * `(implementation, intentHash)` plus the pool/version plumbing. The `implementation`
 * IS the intent type (a clone of DepositSIPA, RegistrationSIPA, …); `intentHash`
 * (`keccak256(intentData)`) is the single commitment word. There is no recipient word
 * and no per-intent field: the recipient lives inside a deposit's intentData exactly
 * as a name sits inside a registration's.
 *
 * At the pinned vendor/oxide commit each SIPA is an ERC-1167 clone of `implementation`,
 * with the six per-SIPA values embedded as immutable args in the proxy bytecode. The
 * address commits to `keccak256(cloneInitCode)` where `cloneInitCode` is the OZ 5.6.1
 * proxy template wrapping `implementation` and the `args` blob, not the full SIPA
 * creation code.
 *
 * The CREATE2 deployer is the **Registry** — `SIPAFactory` is a delegatecalled
 * library, so `address(this)` inside `predictDeterministicAddressWithImmutableArgs`
 * is the Registry, not the separately-listed sipaFactory library address. The
 * on-chain `Registry.predictSIPA` stays the source of truth; this mirror is a pinned
 * parity check plus the offline path for note-derived lookups.
 *
 * PHASE-4: the shared SIPA-intents lib owns this derivation; the discovery import of
 * `computeSIPAAddress` swaps to it. This module is its 1:1 stand-in on the pre-vendor base.
 */

import { toBufferBE } from "@aztec/foundation/bigint-buffer"
import { keccak256 } from "@aztec/foundation/crypto/keccak"
import { EthAddress } from "@aztec/foundation/eth-address"

import {
  CLONE_INITCODE_HEAD,
  CLONE_INITCODE_TAIL,
  CLONE_RUNTIME_BASE_LENGTH,
} from "./sipaCreationCode"

export interface SipaAddressInputs {
  /** The CREATE2 deployer — the Registry (see module doc). */
  registry: EthAddress
  /** The intent-type implementation each clone delegates to (DepositSIPA, RegistrationSIPA, …). */
  implementation: EthAddress
  /**
   * `keccak256(intentData)`, the SIPA's single commitment word (the first `SIPA.Args` field). A full
   * 32-byte hash — it can exceed the BN254 field, so it is a raw `Buffer`, never an `Fr`.
   */
  intentHash: Buffer
  recoveryAddress: EthAddress
  rollupVersion: bigint
  depositPool: EthAddress
  depositFeeStore: EthAddress
  /** Whether the SIPA may be swept more than once; part of the CREATE2 commitment. */
  resweepable: boolean
}

const ZERO_SALT = Buffer.alloc(32)

/** An address as one 32-byte abi.encode word (left-padded). */
function addressWord(address: EthAddress): Buffer {
  return Buffer.concat([Buffer.alloc(12), address.toBuffer()])
}

export function computeSIPAAddress(inputs: SipaAddressInputs): EthAddress {
  if (inputs.intentHash.length !== 32) {
    throw new Error(`computeSIPAAddress: intentHash must be 32 bytes, got ${inputs.intentHash.length}`)
  }
  // abi.encode(SIPA.Args{...}) — a static tuple, so each field is one 32-byte word in order.
  const args = Buffer.concat([
    inputs.intentHash,
    addressWord(inputs.recoveryAddress),
    toBufferBE(inputs.rollupVersion, 32),
    addressWord(inputs.depositPool),
    addressWord(inputs.depositFeeStore),
    toBufferBE(inputs.resweepable ? 1n : 0n, 32),
  ])

  // OZ 5.6.1 clone-with-immutable-args init code:
  //   0x61 ‖ uint16(args.length + 0x2d) ‖ HEAD ‖ implementation ‖ TAIL ‖ args
  const runtimeLength = args.length + CLONE_RUNTIME_BASE_LENGTH
  const sizePrefix = Buffer.from([0x61, (runtimeLength >> 8) & 0xff, runtimeLength & 0xff])
  const initCode = Buffer.concat([
    sizePrefix,
    Buffer.from(CLONE_INITCODE_HEAD.slice(2), "hex"),
    inputs.implementation.toBuffer(),
    Buffer.from(CLONE_INITCODE_TAIL.slice(2), "hex"),
    args,
  ])

  const digest = keccak256(
    Buffer.concat([
      Buffer.from([0xff]),
      inputs.registry.toBuffer(),
      ZERO_SALT,
      keccak256(initCode),
    ]),
  )
  return new EthAddress(digest.subarray(12))
}
