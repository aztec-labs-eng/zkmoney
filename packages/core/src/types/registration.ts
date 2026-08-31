// Registration-by-deposit shared types (registration-fee.md §SIPA / §Registry).
//
// Leaf types only — no runtime, no @aztec/* or workspace imports. Mirrors the on-chain
// `AccountRegistry.User` struct field-for-field so the client encoder that produces
// `recordData` and the contract that `abi.decode`s it agree byte-for-byte.
//
// NOTE: this mirrors PR #1181 (feat/registration-core-types). When that lands on the base branch,
// drop this file and import from there instead.

/** secp256k1 public-key point — the on-chain `K1Point { uint256 x; uint256 y; }`. */
export interface K1PointArg {
  x: bigint
  y: bigint
}

/**
 * The identity record the registry stores, in the EXACT field order the contract
 * `abi.decode(recordData, (address, AccountRegistry.User))` expects.
 *
 * - `nameHash`  — the wire nameHash the Registry keys on (`bytes32`).
 * - `l2Address` — the L2 account recorded as `User.l2Address` (`bytes32`).
 * - `rollupVersion` — binds the name to a rollup (`uint256`).
 * - `publicKey` — the user's registry stealth key (`K1Point`).
 * - `resolverOperator` — the gateway operator EOA serving this user; keys the `ResolverOperator` record.
 * - `resolver` — the resolution module. Ignored at registration: the registry stamps `latestResolver`,
 *   so clients leave it zero.
 */
export interface UserRecord {
  nameHash: `0x${string}`
  l2Address: `0x${string}`
  rollupVersion: bigint
  publicKey: K1PointArg
  resolverOperator: `0x${string}`
  resolver: `0x${string}`
}

/**
 * The full registration intent a registration SIPA commits to: the identity record plus the payment
 * routing only `RegistrationController` reads.
 *
 * - `owner` — the predicted OxideAccount; `FACTORY.predictAccountAddress(bootstrapKey)` must equal it.
 * - `beneficiaryId` — the allowlisted fee beneficiary the client selected.
 * - `recipientCommitment` — the owner's L2 recipient the SIPA base bridges the post-fee remainder to.
 */
export interface RegistrationIntent {
  owner: `0x${string}`
  user: UserRecord
  beneficiaryId: bigint
  recipientCommitment: `0x${string}`
}
