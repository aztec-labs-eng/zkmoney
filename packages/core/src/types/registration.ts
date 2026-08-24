// Registration-by-deposit shared types (registration-fee.md §SIPA / §Registry).
//
// Leaf types only — no runtime, no @aztec/* or workspace imports. Mirrors the on-chain
// `AccountRegistry.RegistrationRecord` struct field-for-field so the client encoder that produces
// `registrationData` and the contract that `abi.decode`s it agree byte-for-byte.
//
// NOTE: this mirrors PR #1181 (feat/registration-core-types). When that lands on the base branch,
// drop this file and import from there instead.

/** secp256k1 public-key point — the on-chain `K1Point { uint256 x; uint256 y; }`. */
export interface K1PointArg {
  x: bigint
  y: bigint
}

/**
 * The full record a registration SIPA commits to, in the EXACT field order the contract
 * `abi.decode(registrationData, (RegistrationRecord))` expects. All fields are static, so the ABI
 * encoding is the inline concatenation of the nine 32-byte words (publicKey is two words).
 *
 * - `nameHash`  — the wire nameHash the Registry keys on (`bytes32`).
 * - `owner`     — the predicted OxideAccount; `FACTORY.predictAccountAddress(bootstrapKey)` must equal it (`address`).
 * - `publicKey` — the user's registry stealth key (`K1Point`).
 * - `l2Address` — the L2 account recorded as `User.l2Address` (`bytes32`).
 * - `resolver`  — the resolver owner recorded as `User.resolver` (`address`).
 * - `rollupVersion` — binds the name to a rollup (`uint256`).
 * - `beneficiaryId` — the allowlisted fee beneficiary the client selected (`uint256`).
 * - `recipientCommitment` — the owner's L2 recipient the SIPA base bridges the post-fee remainder to (`bytes32`).
 */
export interface RegistrationRecord {
  nameHash: `0x${string}`
  owner: `0x${string}`
  publicKey: K1PointArg
  l2Address: `0x${string}`
  resolver: `0x${string}`
  rollupVersion: bigint
  beneficiaryId: bigint
  recipientCommitment: `0x${string}`
}
