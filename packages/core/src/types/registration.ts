// Registration-by-deposit shared types (registration-fee.md §SIPA / §Registry).
//
// Leaf types only — no runtime, no @aztec/* or workspace imports. Mirrors oxide's
// `AccountMetadataRegistry.UserRecord` struct and its `RegistrationIntent` codec field-for-field,
// so the client encoder that produces `recordData` and the contract that `abi.decode`s it agree
// byte-for-byte.

/** secp256k1 public-key point — the on-chain `K1Point { uint256 x; uint256 y; }`. */
export interface K1PointArg {
  x: bigint
  y: bigint
}

/**
 * The per-user record the AccountMetadataRegistry stores, in the EXACT field order the contract
 * `abi.decode(recordData, (address, bytes32, AccountMetadataRegistry.UserRecord))` expects. The
 * name itself lives in the NameRegistry, so no nameHash and no resolver here.
 *
 * - `l2Address` — the L2 account recorded as `UserRecord.l2Address` (`bytes32`).
 * - `rollupVersion` — binds the record to a rollup (`uint256`).
 * - `publicKey` — the user's registry stealth key (`K1Point`).
 * - `resolverOperator` — the gateway operator EOA serving this user; keys the `ResolverOperator` record.
 * - `xmtpPublicKey` — the user's XMTP messaging key (`K1Point`), so a contact who resolves the name
 *   can reach their inbox; the zero point when they have none.
 */
export interface UserRecord {
  l2Address: `0x${string}`
  rollupVersion: bigint
  publicKey: K1PointArg
  resolverOperator: `0x${string}`
  xmtpPublicKey: K1PointArg
}

/**
 * The full registration intent a registration SIPA commits to: the registration record plus the
 * payment routing only `RegistrationController` reads.
 *
 * - `owner` — the predicted OxideAccount; `FACTORY.predictAccountAddress(bootstrapKey)` must equal it.
 * - `nameHash` — the wire nameHash the NameRegistry keys the claim on (`bytes32`).
 * - `record` — the metadata the controller writes to the AccountMetadataRegistry once the name is
 *   claimed.
 * - `beneficiaryId` — the allowlisted fee beneficiary the client selected.
 * - `recipientCommitment` — the owner's L2 recipient the SIPA base bridges the post-fee remainder to.
 * - `namePortalRecipient` — the L2 address the NamePortal reports the claimed name to. Zero notifies
 *   nobody, which is what a deployment with no registration-gated rail commits to.
 */
export interface RegistrationIntent {
  owner: `0x${string}`
  nameHash: `0x${string}`
  record: UserRecord
  beneficiaryId: bigint
  recipientCommitment: `0x${string}`
  namePortalRecipient: `0x${string}`
}
