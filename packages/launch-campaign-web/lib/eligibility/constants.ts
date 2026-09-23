// Central eligibility constants. TREE_DEPTH is mirrored as a `global` in the Noir circuit
// (circuits/eligibility/src/main.nr), and the tree hash is Poseidon2 on both sides
// (@zkpassport/poseidon2 here, `poseidon::poseidon2::Poseidon2::hash` in-circuit, verified to
// produce identical field values).

/** Numeric ids hashed into eligibility leaves: leaf = Poseidon2(category, address). */
export const ELIGIBLE_ADDRESS_CATEGORY_ID = {
  /** Past zk.money (v1 or v2) user. */
  ZKMONEY_USER: 1,
  /** Aztec token sale participant. */
  AZTEC_TOKEN_SALE_PARTICIPANT: 2,
} as const

export type EligibleAddressCategoryId =
  (typeof ELIGIBLE_ADDRESS_CATEGORY_ID)[keyof typeof ELIGIBLE_ADDRESS_CATEGORY_ID]

/** Merkle tree depth. 2^19 = 524,288 possible leaves. */
export const TREE_DEPTH = 19

/** Empty-leaf value for unused tree positions. */
export const ZERO_LEAF = BigInt(0)

/**
 * The message a wallet signs to prove address ownership. The EIP-191 digest of this exact text is
 * baked into the circuit as EXPECTED_MESSAGE_HASH, so changing it means regenerating that
 * constant, rebuilding the committed artifact (pnpm build:circuit), and invalidating every
 * previously-issued nullifier.
 */
export const SIGN_MESSAGE =
  "Verify address ownership for the new zk.money. This does not authorise access to any funds."
