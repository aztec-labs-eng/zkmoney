use aztec::protocol::{
    address::{AztecAddress, EthAddress},
    hash::sha256_to_field,
    traits::ToField,
};

/// Domain magic for hash computations.
/// "OBSIDION_BRIDGE\0" = 16 bytes
/// Must match TypeScript DOMAIN_MAGIC and L1 portal.
global DOMAIN_MAGIC: [u8; 16] = [
    0x4f, 0x42, 0x53, 0x49, 0x44, 0x49, 0x4f, 0x4e, // "OBSIDION"
    0x5f, 0x42, 0x52, 0x49, 0x44, 0x47, 0x45, 0x00, // "_BRIDGE\0"
];

/// Constant secret for NO_SECRET design
/// The secret preimage is 0 - Aztec protocol internally computes hash(0) for verification
pub global CONSTANT_SECRET: Field = 0;

/// Compute the claim contentHash.
///
/// Layout (88 bytes): DOMAIN_MAGIC(16) || recipientHash(32) || amount(32) || sweep_nonce(8)
///
/// `sweep_nonce` is the per-sweep counter on the StealthDeposit contract:
/// 0 for the constructor sweep, 1, 2, ... for each subsequent sweep() call.
/// Distinct from the address_nonce baked into recipient_hash.
///
/// Must match L1 portal contentHash and TS computeClaimContentHash.
pub fn get_claim_content_hash(recipient_hash: Field, amount: u128, sweep_nonce: u64) -> Field {
    let mut hash_bytes: [u8; 88] = [0; 88];

    // DOMAIN_MAGIC (16 bytes) at offset 0
    for i in 0..16 {
        hash_bytes[i] = DOMAIN_MAGIC[i];
    }

    // recipientHash (32 bytes) at offset 16
    let recipient_hash_bytes: [u8; 32] = recipient_hash.to_be_bytes();
    for i in 0..32 {
        hash_bytes[16 + i] = recipient_hash_bytes[i];
    }

    // amount (32 bytes) at offset 48
    let amount_bytes: [u8; 32] = (amount as Field).to_be_bytes();
    for i in 0..32 {
        hash_bytes[48 + i] = amount_bytes[i];
    }

    // sweep_nonce (8 bytes) at offset 80
    let nonce_bytes: [u8; 8] = (sweep_nonce as Field).to_be_bytes();
    for i in 0..8 {
        hash_bytes[80 + i] = nonce_bytes[i];
    }

    sha256_to_field(hash_bytes)
}

/// Compute the content hash for a withdraw message (L2->L1).
/// Must match the L1 portal's content hash format:
///   sha256ToField(abi.encodeWithSignature("withdraw(address,uint256,address)", recipient, amount, caller_on_l1))
///
/// For the permissionless "relayer sweep" design (Option A), we commit caller_on_l1 = 0x0.
///
/// Layout (100 bytes): selector(4) || recipient(32) || amount(32) || caller_on_l1(32)
pub fn get_withdraw_content_hash(recipient: EthAddress, amount: u128) -> Field {
    let mut hash_bytes: [u8; 100] = [0; 100];
    let amount_bytes: [u8; 32] = (amount as Field).to_be_bytes();

    // Selector: keccak256("withdraw(address,uint256,address)")[0:4]
    let selector = comptime { keccak256::keccak256("withdraw(address,uint256,address)".as_bytes(), 33) };

    for i in 0..4 {
        hash_bytes[i] = selector[i];
    }

    // recipient (address) encoded as 32 bytes, right-aligned (last 20 bytes)
    let recipient_bytes: [u8; 32] = recipient.to_field().to_be_bytes();
    for i in 0..20 {
        hash_bytes[4 + 12 + i] = recipient_bytes[12 + i];
    }

    // amount (uint256) at offset 36
    for i in 0..32 {
        hash_bytes[36 + i] = amount_bytes[i];
    }

    // caller_on_l1 (address) at offset 68 is left as all zeros (caller = 0x0)

    sha256_to_field(hash_bytes)
}

/// Compute the stealth recipientHash.
///
/// Layout (108 bytes):
///   DOMAIN_MAGIC(16) || chainId(8) || portal(20) || recipient(32) || salt(32)
///
/// Per-resolution uniqueness flows entirely through `salt` (the ECDH shared
/// secret, which the gateway varies per resolution via a fresh ephemeral
/// key). No explicit resolution nonce is needed.
///
/// Must match L1 portal and TS computeRecipientHash.
pub fn compute_recipient_hash(
    portal: EthAddress,
    recipient: AztecAddress,
    salt: Field,
    l1_chain_id: Field,
) -> Field {
    let mut hash_bytes: [u8; 108] = [0; 108];

    // DOMAIN_MAGIC (16 bytes) at offset 0
    for i in 0..16 {
        hash_bytes[i] = DOMAIN_MAGIC[i];
    }

    // chainId (8 bytes, big-endian) at offset 16
    let chain_id_bytes: [u8; 8] = l1_chain_id.to_be_bytes();
    for i in 0..8 {
        hash_bytes[16 + i] = chain_id_bytes[i];
    }

    // portal (20 bytes) at offset 24
    let portal_bytes: [u8; 32] = portal.to_field().to_be_bytes();
    for i in 0..20 {
        hash_bytes[24 + i] = portal_bytes[12 + i]; // Last 20 bytes of 32-byte Field
    }

    // recipient (32 bytes) at offset 44
    let recipient_bytes: [u8; 32] = recipient.to_field().to_be_bytes();
    for i in 0..32 {
        hash_bytes[44 + i] = recipient_bytes[i];
    }

    // salt (32 bytes) at offset 76
    let salt_bytes: [u8; 32] = salt.to_be_bytes();
    for i in 0..32 {
        hash_bytes[76 + i] = salt_bytes[i];
    }

    sha256_to_field(hash_bytes)
}
