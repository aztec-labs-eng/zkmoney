/**
 * Offline SIPA CREATE2 derivation — the recipient-side mirror of
 * `SIPAFactory.computeSIPA`
 * (`Clones.predictDeterministicAddressWithImmutableArgs(implementation, args, bytes32(0))`).
 * Primary-path load-bearing: computing the SIPA address from a discovered note's
 * `message_secret` is what locates the L1 `Sweep` log that supplies the claim
 * inputs.
 *
 * At the pinned vendor/oxide commit each SIPA is an ERC-1167 clone of a shared
 * `implementation`, with the seven per-SIPA values embedded as immutable args in the
 * proxy bytecode (they were constructor args before the clone rework). The address
 * therefore commits to `keccak256(cloneInitCode)` where `cloneInitCode` is the OZ
 * 5.6.1 proxy template wrapping `implementation` and the `args` blob — not the full
 * SIPA creation code.
 *
 * The CREATE2 deployer is the **Registry** — `SIPAFactory` is a delegatecalled
 * library, so `address(this)` inside `predictDeterministicAddressWithImmutableArgs`
 * is the Registry, not the separately-listed sipaFactory library address. The
 * on-chain `Registry.predictSIPA` stays the source of truth; this mirror is a pinned
 * parity check plus the offline path for note-derived lookups.
 */

import { toBufferBE } from "@aztec/foundation/bigint-buffer"
import { keccak256 } from "@aztec/foundation/crypto/keccak"
import { EthAddress } from "@aztec/foundation/eth-address"
import type { Fr } from "@aztec/foundation/curves/bn254"

import {
  CLONE_INITCODE_HEAD,
  CLONE_INITCODE_TAIL,
  CLONE_RUNTIME_BASE_LENGTH,
} from "./sipaCreationCode"

export interface SipaAddressInputs {
  /** The CREATE2 deployer — the Registry (see module doc). */
  registry: EthAddress
  /** The shared SIPA implementation each clone delegates to (`Registry.sipaImplementation()`). */
  sipaImplementation: EthAddress
  recipientCommitment: Fr
  recoveryAddress: EthAddress
  rollupVersion: bigint
  depositPool: EthAddress
  depositFeeStore: EthAddress
  /** Whether the SIPA may be swept more than once; part of the CREATE2 commitment. */
  resweepable: boolean
  /**
   * `keccak256(registrationData)` committing this SIPA to a name registration, or zero (the
   * default) for a plain deposit. A full 32-byte hash — it can exceed the BN254 field, so it is a
   * raw `Buffer`, never an `Fr`. Part of the CREATE2 commitment (the seventh `SIPA.Args` word).
   */
  registration?: Buffer
}

const ZERO_SALT = Buffer.alloc(32)
const ZERO_REGISTRATION = Buffer.alloc(32)

/** An address as one 32-byte abi.encode word (left-padded). */
function addressWord(address: EthAddress): Buffer {
  return Buffer.concat([Buffer.alloc(12), address.toBuffer()])
}

export function computeSIPAAddress(inputs: SipaAddressInputs): EthAddress {
  const registration = inputs.registration ?? ZERO_REGISTRATION
  if (registration.length !== 32) {
    throw new Error(`computeSIPAAddress: registration must be 32 bytes, got ${registration.length}`)
  }
  // abi.encode(SIPA.Args{...}) — a static tuple, so each field is one 32-byte word in order.
  const args = Buffer.concat([
    inputs.recipientCommitment.toBuffer(),
    addressWord(inputs.recoveryAddress),
    toBufferBE(inputs.rollupVersion, 32),
    addressWord(inputs.depositPool),
    addressWord(inputs.depositFeeStore),
    toBufferBE(inputs.resweepable ? 1n : 0n, 32),
    registration,
  ])

  // OZ 5.6.1 clone-with-immutable-args init code:
  //   0x61 ‖ uint16(args.length + 0x2d) ‖ HEAD ‖ implementation ‖ TAIL ‖ args
  const runtimeLength = args.length + CLONE_RUNTIME_BASE_LENGTH
  const sizePrefix = Buffer.from([0x61, (runtimeLength >> 8) & 0xff, runtimeLength & 0xff])
  const initCode = Buffer.concat([
    sizePrefix,
    Buffer.from(CLONE_INITCODE_HEAD.slice(2), "hex"),
    inputs.sipaImplementation.toBuffer(),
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
