/**
 * The protocol constants that only zk.money's code reads: the stealth resolution, the secp256k1 limbs, the L1
 * operation calldata tiers and the relayer's priority fee cap. Their values equal Oxide's `oxide_lib/src/constants.nr`
 * at c6806ecc, where they were defined before the app moved out of Oxide.
 *
 * Two more copies exist: the `ZkMoneyConstants` Solidity library in packages/l1-contracts/solidity and the Noir module
 * in packages/contracts. A parity test pins all three to these values.
 */

/** The domain separator of the stealth key derivation: `sha256_to_field("OXIDE_STEALTH_RESOLUTION")`. */
export const DOM_SEP__STEALTH_K = 0x8b6a41145c2309231109ae29649177a76f92d7df34703281d44018b565e9f3n
/** The upper bound on nonces per resolver, recipient and day. */
export const MAX_NONCE = 1000000
/** The high 128 bits of the secp256k1 group order. */
export const K1_N_HI = 0xfffffffffffffffffffffffffffffffen
/** The low 128 bits of the secp256k1 group order. */
export const K1_N_LO = 0xbaaedce6af48a03bbfd25e8cd0364141n
/** The high 128 bits of the secp256k1 field modulus. */
export const K1_P_HI = 0xffffffffffffffffffffffffffffffffn
/** The low 128 bits of the secp256k1 field modulus. */
export const K1_P_LO = 0xfffffffffffffffffffffffefffffc2fn
/** The cap on the priority fee a relayer quote or a subsidy pays: 0.1 gwei. */
export const MAX_PRIORITY_FEE_WEI = 0x5f5e100n
/** The fields of a broadcast L1 operation before its calldata. */
export const L1_OPERATION_METADATA_FIELDS = 6
/** The calldata fields of each Broadcaster size tier. */
export const L1_OPERATION_CALLDATA_FIELDS_2K = 67
export const L1_OPERATION_CALLDATA_FIELDS_4K = 133
export const L1_OPERATION_CALLDATA_FIELDS_16K = 529
export const L1_OPERATION_CALLDATA_FIELDS_32K = 1058
export const L1_OPERATION_CALLDATA_FIELDS_64K = 2115
export const L1_OPERATION_CALLDATA_FIELDS_128K = 4229
