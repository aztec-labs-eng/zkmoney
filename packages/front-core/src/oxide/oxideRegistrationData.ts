/**
 * Registration-by-deposit payload encoding (registration-fee.md §SIPA / §Registry).
 *
 * `registrationData` is the registration intent's `intentData`: `abi.encode(bytes recordData,
 * uint256 beneficiaryId, bytes32 recipientCommitment)`, where `recordData` is the identity slice
 * `abi.encode(address owner, AccountRegistry.User user)`. The registration SIPA is a
 * `RegistrationSIPA` intent whose single committed word is `intentHash =
 * keccak256(registrationData)`, so any variant — a swapped routing key, a different beneficiary — is
 * a different SIPA address the payer never funded.
 *
 * `consentSig` (see {@link ./oxideAccountKeys.signRegistrationConsent}) signs `consentDigest` over
 * `recordData` alone plus the chain and registry: binding the registry rather than the controller
 * keeps a consent valid across a controller roll, and it cannot be replayed across chains or
 * registries.
 *
 * The encoding is pinned byte-for-byte against the contract by the anvil parity test: the derived
 * SIPA address here must equal the deployed `SIPAFactory.predictSIPA` over the same intent.
 */

import { type Hex, encodeAbiParameters, keccak256 } from "viem"
import type { RegistrationIntent, UserRecord } from "@obsidion/core/types"

/**
 * `recordData` — `abi.encode(address owner, AccountRegistry.User user)`. Every field is static, so
 * the tuple encodes inline (no offset).
 */
const USER_RECORD_ABI = [
  { name: "owner", type: "address" },
  {
    name: "user",
    type: "tuple",
    components: [
      { name: "nameHash", type: "bytes32" },
      { name: "l2Address", type: "bytes32" },
      { name: "rollupVersion", type: "uint256" },
      {
        name: "publicKey",
        type: "tuple",
        components: [
          { name: "x", type: "uint256" },
          { name: "y", type: "uint256" },
        ],
      },
      { name: "resolverOperator", type: "address" },
      { name: "resolver", type: "address" },
    ],
  },
] as const

const REGISTRATION_INTENT_ABI = [
  { type: "bytes" },
  { type: "uint256" },
  { type: "bytes32" },
] as const

/** The identity slice the registry decodes and the owner's consent signature covers. */
export function encodeUserRecord(owner: Hex, user: UserRecord): Hex {
  return encodeAbiParameters(USER_RECORD_ABI, [owner, user])
}

/** ABI-encode the full intent — the `registrationData` bytes the SIPA commits to and `register` decodes. */
export function encodeRegistrationData(intent: RegistrationIntent): Hex {
  return encodeAbiParameters(REGISTRATION_INTENT_ABI, [
    encodeUserRecord(intent.owner, intent.user),
    intent.beneficiaryId,
    intent.recipientCommitment,
  ])
}

/** `keccak256(registrationData)` — the registration intent's `intentHash` (its single committed word). */
export function registrationCommitment(intent: RegistrationIntent): Hex {
  return keccak256(encodeRegistrationData(intent))
}

/**
 * The consent digest the owner's bootstrap key signs: `keccak256(abi.encode(recordData, chainId,
 * registry))`, matching `RegistrationController._consentDigest`. This is a RAW keccak digest — the
 * signer must sign it directly, with no EIP-191/EIP-712 prefix.
 */
export function consentDigest(recordData: Hex, chainId: number | bigint, registry: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes" }, { type: "uint256" }, { type: "address" }],
      [recordData, BigInt(chainId), registry],
    ),
  )
}
