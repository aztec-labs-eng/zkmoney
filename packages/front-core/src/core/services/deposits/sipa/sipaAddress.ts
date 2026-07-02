/**
 * Offline SIPA CREATE2 derivation — the recipient-side mirror of
 * `SIPAFactory.computeSIPA` (`Create2.computeAddress(bytes32(0),
 * keccak256(creationCode ‖ abi.encode(ctor args)))`). Primary-path
 * load-bearing: computing the SIPA address from a discovered note's
 * `message_secret` is what locates the L1 `Sweep` log that supplies the
 * claim inputs.
 *
 * The CREATE2 deployer is the **Registry** — `SIPAFactory` is a
 * delegatecalled library, so `address(this)` inside `computeAddress` is the
 * Registry, not the separately-listed sipaFactory library address. The
 * on-chain `Registry.predictSIPA` stays the source of truth; this mirror is
 * a pinned parity check plus the offline path for note-derived lookups.
 */

import { toBufferBE } from "@aztec/foundation/bigint-buffer"
import { keccak256 } from "@aztec/foundation/crypto/keccak"
import { EthAddress } from "@aztec/foundation/eth-address"
import type { Fr } from "@aztec/foundation/curves/bn254"

import { SIPA_CREATION_CODE } from "./sipaCreationCode"

export interface SipaAddressInputs {
  /** The CREATE2 deployer — the Registry (see module doc). */
  registry: EthAddress
  recipientHash: Fr
  recoveryAddress: EthAddress
  rollupVersion: bigint
  depositPool: EthAddress
  depositFeeStore: EthAddress
}

const ZERO_SALT = Buffer.alloc(32)

/** An address as one 32-byte abi.encode word (left-padded). */
function addressWord(address: EthAddress): Buffer {
  return Buffer.concat([Buffer.alloc(12), address.toBuffer()])
}

export function computeSIPAAddress(inputs: SipaAddressInputs): EthAddress {
  const constructorArgs = Buffer.concat([
    inputs.recipientHash.toBuffer(),
    addressWord(inputs.recoveryAddress),
    toBufferBE(inputs.rollupVersion, 32),
    addressWord(inputs.depositPool),
    addressWord(inputs.depositFeeStore),
  ])
  const initCode = Buffer.concat([Buffer.from(SIPA_CREATION_CODE.slice(2), "hex"), constructorArgs])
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
