/**
 * Registration-by-deposit payload encoding (registration-fee.md §SIPA / §Registry).
 *
 * `registrationData` is the ABI encoding of the on-chain `AccountRegistry.RegistrationRecord`, the
 * full record the registry writes. The registration SIPA is a `RegistrationSIPA` intent whose single
 * committed word is `intentHash = keccak256(registrationData)`, so any variant — a swapped routing
 * key, a different beneficiary — is a different SIPA address the payer never funded. `consentSig` (see
 * {@link ./oxideAccountKeys.signRegistrationConsent}) signs `consentDigest` over the same bytes plus
 * the chain and registry, so it cannot be replayed across chains or registries.
 *
 * The encoding is pinned byte-for-byte against the contract by the anvil parity test: the derived
 * SIPA address here must equal the deployed `Registry.predictSIPA` over the same record.
 */

import { type Hex, encodeAbiParameters, keccak256 } from "viem"
import type { RegistrationRecord } from "@obsidion/core/types"

/**
 * The `RegistrationRecord` struct as a single static ABI tuple, matching the contract's
 * `abi.decode(registrationData, (RegistrationRecord))`. Every field is static, so the tuple encodes
 * inline (no offset) — identical bytes to the contract's `abi.encode(record)`.
 */
const REGISTRATION_RECORD_ABI = [
  {
    type: "tuple",
    components: [
      { name: "nameHash", type: "bytes32" },
      { name: "owner", type: "address" },
      {
        name: "publicKey",
        type: "tuple",
        components: [
          { name: "x", type: "uint256" },
          { name: "y", type: "uint256" },
        ],
      },
      { name: "l2Address", type: "bytes32" },
      { name: "resolver", type: "address" },
      { name: "rollupVersion", type: "uint256" },
      { name: "beneficiaryId", type: "uint256" },
      { name: "recipientCommitment", type: "bytes32" },
    ],
  },
] as const

/** ABI-encode the full record — the `registrationData` bytes the SIPA commits to and `register` decodes. */
export function encodeRegistrationData(record: RegistrationRecord): Hex {
  return encodeAbiParameters(REGISTRATION_RECORD_ABI, [record])
}

/** `keccak256(registrationData)` — the registration intent's `intentHash` (its single committed word). */
export function registrationCommitment(record: RegistrationRecord): Hex {
  return keccak256(encodeRegistrationData(record))
}

/**
 * The consent digest the owner's bootstrap key signs: `keccak256(abi.encode(registrationData,
 * chainId, registry))`, matching `AccountRegistry._consentDigest`. Binding the chain and the
 * registry stops the signature from being replayed against another chain or registry. This is a RAW
 * keccak digest — the signer must sign it directly, with no EIP-191/EIP-712 prefix.
 */
export function consentDigest(registrationData: Hex, chainId: number | bigint, registry: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes" }, { type: "uint256" }, { type: "address" }],
      [registrationData, BigInt(chainId), registry],
    ),
  )
}
