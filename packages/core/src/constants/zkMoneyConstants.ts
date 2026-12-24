/**
 * The protocol constants that only zk.money's code reads: the stealth resolution and the secp256k1 field limbs. Their
 * values equal Oxide's `oxide_lib/src/constants.nr` at c6806ecc, where they were defined before the app moved out of
 * Oxide.
 *
 * Two more copies exist: the `ZkMoneyConstants` Solidity library in packages/l1-contracts/solidity and the Noir module
 * in packages/contracts. A parity test pins all three to these values.
 */

/** The domain separator of the stealth key derivation: `sha256_to_field("OXIDE_STEALTH_RESOLUTION")`. */
export const DOM_SEP__STEALTH_K = 0x8b6a41145c2309231109ae29649177a76f92d7df34703281d44018b565e9f3n
/** The upper bound on nonces per resolver, recipient and day. */
export const MAX_NONCE = 1000000
/** The high 128 bits of the secp256k1 field modulus. */
export const K1_P_HI = 0xffffffffffffffffffffffffffffffffn
/** The low 128 bits of the secp256k1 field modulus. */
export const K1_P_LO = 0xfffffffffffffffffffffffefffffc2fn
