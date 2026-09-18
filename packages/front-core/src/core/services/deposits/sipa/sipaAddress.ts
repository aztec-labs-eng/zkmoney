/**
 * Offline SIPA CREATE2 derivation — the recipient-side mirror of
 * `SIPAFactory.computeSIPA`
 * (`Clones.predictDeterministicAddressWithImmutableArgs(implementation, args, bytes32(0))`).
 * Primary-path load-bearing: computing the SIPA address from a discovered note's
 * `message_secret` is what locates the L1 `Sweep` log that supplies the claim
 * inputs.
 *
 * At the pinned vendor/oxide commit each SIPA is an ERC-1167 clone of an intent-type
 * `implementation` (`DepositSIPA` / `RegistrationSIPA`), with the four per-SIPA values
 * embedded as immutable args in the proxy bytecode. The first committed word is the
 * generic `intentHash = keccak256(intentData)`; the intent type lives in the
 * `implementation` the clone delegates to. The address therefore commits to
 * `keccak256(cloneInitCode)` where `cloneInitCode` is the OZ 5.6.1 proxy template
 * wrapping `implementation` and the `args` blob — not the full SIPA creation code.
 *
 * The deposit pool and fee store are constructor immutables on the implementation, not
 * caller-chosen args, so the clone commits to them only through `implementation` — which
 * is version-scoped for exactly that reason.
 *
 * The CREATE2 deployer is the **SIPAFactory**: a permanent, standalone contract deployed
 * once per environment, so every SIPA address commits to it. The on-chain
 * `SIPAFactory.predictSIPA` stays the source of truth; this mirror is a pinned parity
 * check plus the offline path for note-derived lookups.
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
  /** The CREATE2 deployer — the SIPAFactory (see module doc). */
  sipaFactory: EthAddress
  /** The intent-type implementation the clone delegates to (deposit / registration impl). */
  implementation: EthAddress
  /** `keccak256(intentData)` — the single committed word, as its raw 32 bytes. */
  intentHash: Buffer
  /** `deriveRecoveryCommitment(sharedSecretSalt, account)`, as its raw 32 bytes. */
  recoveryCommitment: Buffer
  rollupVersion: bigint
  /** Whether the SIPA may be swept more than once; part of the CREATE2 commitment. */
  resweepable: boolean
}

const ZERO_SALT = Buffer.alloc(32)

export function computeSIPAAddress(inputs: SipaAddressInputs): EthAddress {
  if (inputs.intentHash.length !== 32) {
    throw new Error(`computeSIPAAddress: intentHash must be 32 bytes, got ${inputs.intentHash.length}`)
  }
  if (inputs.recoveryCommitment.length !== 32) {
    throw new Error(
      `computeSIPAAddress: recoveryCommitment must be 32 bytes, got ${inputs.recoveryCommitment.length}`,
    )
  }
  // abi.encode(SIPABase.Args{...}) — a static tuple, so each field is one 32-byte word in order.
  const args = Buffer.concat([
    inputs.intentHash,
    inputs.recoveryCommitment,
    toBufferBE(inputs.rollupVersion, 32),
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
      inputs.sipaFactory.toBuffer(),
      ZERO_SALT,
      keccak256(initCode),
    ]),
  )
  return new EthAddress(digest.subarray(12))
}
