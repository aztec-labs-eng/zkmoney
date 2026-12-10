//! The constants only zk.money's Noir, Solidity and TypeScript read. They moved from Oxide's
//! `noir-projects/oxide_lib/src/constants.nr` with the same values; `ZkMoneyConstants` (Solidity) and
//! the TS module hold copies.

use aztec::protocol::hash::sha256_to_field;

// Cap on the L1 priority fee per gas, in wei. Subsidy pays for gas at no more than the base fee plus this cap, and
// the relayer signs L1 operations with a priority fee of no more than this cap. This is done to protect the subsidy
// from griefing attacks by the relayer.
pub global MAX_PRIORITY_FEE_WEI: u128 = 100_000_000; // 0.1 gwei

pub global DOM_SEP__STEALTH_K: Field = sha256_to_field("OXIDE_STEALTH_RESOLUTION".as_bytes());
/// `MAX_NONCE` is the upper bound on nonces per (resolver, recipient, day).
pub global MAX_NONCE: u32 = 1_000_000;

// secp256k1 group order, split big-endian into two u128 limbs.
// n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFE BAAEDCE6AF48A03BBFD25E8CD0364141
pub global K1_N_HI: u128 = 0xfffffffffffffffffffffffffffffffe;
pub global K1_N_LO: u128 = 0xbaaedce6af48a03bbfd25e8cd0364141;

// secp256k1 base field prime, split big-endian into two u128 limbs.
// p = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF FFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F
pub global K1_P_HI: u128 = 0xffffffffffffffffffffffffffffffff;
pub global K1_P_LO: u128 = 0xfffffffffffffffffffffffefffffc2f;

pub global L1_OPERATION_METADATA_FIELDS: u32 = 6;
pub global L1_OPERATION_CALLDATA_FIELDS_2K: u32 = 67;
pub global L1_OPERATION_CALLDATA_FIELDS_4K: u32 = 133;
pub global L1_OPERATION_CALLDATA_FIELDS_16K: u32 = 529;
pub global L1_OPERATION_CALLDATA_FIELDS_32K: u32 = 1058;
pub global L1_OPERATION_CALLDATA_FIELDS_64K: u32 = 2115;
pub global L1_OPERATION_CALLDATA_FIELDS_128K: u32 = 4229;
