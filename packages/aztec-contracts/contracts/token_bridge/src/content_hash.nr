use aztec::protocol::{
    address::{AztecAddress, EthAddress},
    hash::sha256_to_field,
    traits::ToField,
};

/// Domain magic for recipient hash computation
/// "OBSIDION_BRIDGE\0" = 16 bytes
/// Must match BridgePolicy.sol and TypeScript implementation
global DOMAIN_MAGIC: [u8; 16] = [
    0x4f, 0x42, 0x53, 0x49, 0x44, 0x49, 0x4f, 0x4e, // "OBSIDION"
    0x5f, 0x42, 0x52, 0x49, 0x44, 0x47, 0x45, 0x00, // "_BRIDGE\0"
];

/// Constant secret for NO_SECRET design
/// The secret preimage is 0 - Aztec protocol internally computes hash(0) for verification
pub global CONSTANT_SECRET: Field = 0;

/// Compute the content hash for a claim message
/// Must match the L1 portal's content hash format:
///   sha256ToField(abi.encodeWithSignature("claim(bytes32,uint256)", recipientHash, amount))
///
/// Layout (68 bytes): selector(4) || recipientHash(32) || amount(32)
/// selector = keccak256("claim(bytes32,uint256)")[0:4]
pub fn get_claim_content_hash(recipient_hash: Field, amount: u128) -> Field {
    let mut hash_bytes: [u8; 68] = [0; 68];
    let recipient_hash_bytes: [u8; 32] = recipient_hash.to_be_bytes();
    let amount_bytes: [u8; 32] = (amount as Field).to_be_bytes();

    // Selector: keccak256("claim(bytes32,uint256)")[0:4]
    // Pre-computed using comptime keccak256
    let selector = comptime { keccak256::keccak256("claim(bytes32,uint256)".as_bytes(), 22) };

    for i in 0..4 {
        hash_bytes[i] = selector[i];
    }

    for i in 0..32 {
        hash_bytes[i + 4] = recipient_hash_bytes[i];
        hash_bytes[i + 36] = amount_bytes[i];
    }

    sha256_to_field(hash_bytes)
}

/// Compute the content hash for a withdraw message (L2->L1)
/// Must match the L1 portal's content hash format:
///   sha256ToField(abi.encodeWithSignature("withdraw(address,uint256,address)", recipient, amount, caller_on_l1))
///
/// For the permissionless "relayer sweep" design (Option A), we commit caller_on_l1 = 0x0.
///
/// Layout (100 bytes): selector(4) || recipient(32) || amount(32) || caller_on_l1(32)
/// selector = keccak256("withdraw(address,uint256,address)")[0:4]
pub fn get_withdraw_content_hash(recipient: EthAddress, amount: u128) -> Field {
    let mut hash_bytes: [u8; 100] = [0; 100];
    let amount_bytes: [u8; 32] = (amount as Field).to_be_bytes();

    // Selector: keccak256("withdraw(address,uint256,address)")[0:4]
    // Pre-computed using comptime keccak256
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

/// Compute recipient hash with domain separator
///
/// Layout (84 bytes):
///   DOMAIN_MAGIC(16) || chainId(8) || portal(20) || recipient(32) || derivation_index(8)
///
/// Must match BridgePolicy.sol::computeRecipientHash and TypeScript implementation
///
/// @param portal The L1 portal address
/// @param recipient The L2 recipient address
/// @param derivation_index The EOA derivation index
/// @param l1_chain_id The L1 chain ID (stored as Field, but only lower 64 bits used)
/// @return The recipient hash (Field-compatible, < 2^254)
pub fn compute_recipient_hash(
    portal: EthAddress,
    recipient: AztecAddress,
    derivation_index: u64,
    l1_chain_id: Field,
) -> Field {
    let mut hash_bytes: [u8; 84] = [0; 84];

    // DOMAIN_MAGIC (16 bytes) at offset 0
    for i in 0..16 {
        hash_bytes[i] = DOMAIN_MAGIC[i];
    }

    // chainId (8 bytes, big-endian) at offset 16
    // Use to_be_bytes::<8> to get the last 8 bytes of the Field
    let chain_id_bytes: [u8; 8] = l1_chain_id.to_be_bytes();
    for i in 0..8 {
        hash_bytes[16 + i] = chain_id_bytes[i];
    }

    // portal (20 bytes) at offset 24
    // EthAddress is stored as a Field, convert to 20 bytes
    let portal_bytes: [u8; 32] = portal.to_field().to_be_bytes();
    for i in 0..20 {
        hash_bytes[24 + i] = portal_bytes[12 + i]; // Last 20 bytes of 32-byte Field
    }

    // recipient (32 bytes) at offset 44
    let recipient_bytes: [u8; 32] = recipient.to_field().to_be_bytes();
    for i in 0..32 {
        hash_bytes[44 + i] = recipient_bytes[i];
    }

    // derivation_index (8 bytes, big-endian) at offset 76
    let index_bytes: [u8; 8] = (derivation_index as Field).to_be_bytes();
    for i in 0..8 {
        hash_bytes[76 + i] = index_bytes[i];
    }

    sha256_to_field(hash_bytes)
}

/// Compute stealth tag from shared secret and recipient address
///
/// Layout (64 bytes): sharedSecret(32) || recipient(32)
///
/// @param shared_secret The ECDH shared secret
/// @param recipient The L2 recipient address
/// @return The stealth tag (Field-compatible, < 2^254)
pub fn compute_stealth_tag(shared_secret: Field, recipient: AztecAddress) -> Field {
    let mut hash_bytes: [u8; 64] = [0; 64];

    // shared_secret (32 bytes) at offset 0
    let secret_bytes: [u8; 32] = shared_secret.to_be_bytes();
    for i in 0..32 {
        hash_bytes[i] = secret_bytes[i];
    }

    // recipient (32 bytes) at offset 32
    let recipient_bytes: [u8; 32] = recipient.to_field().to_be_bytes();
    for i in 0..32 {
        hash_bytes[32 + i] = recipient_bytes[i];
    }

    sha256_to_field(hash_bytes)
}

/// Compute stealth recipient hash with domain separator
///
/// Same layout as compute_recipient_hash but with stealth_tag replacing
/// recipient and nonce replacing derivation_index.
///
/// Layout (84 bytes):
///   DOMAIN_MAGIC(16) || chainId(8) || portal(20) || stealthTag(32) || nonce(8)
///
/// @param portal The L1 portal address
/// @param stealth_tag The stealth tag (replaces raw recipient)
/// @param nonce The deposit nonce (replaces derivation_index)
/// @param l1_chain_id The L1 chain ID
/// @return The recipient hash (Field-compatible, < 2^254)
pub fn compute_stealth_recipient_hash(
    portal: EthAddress,
    stealth_tag: Field,
    nonce: u64,
    l1_chain_id: Field,
) -> Field {
    let mut hash_bytes: [u8; 84] = [0; 84];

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

    // stealth_tag (32 bytes) at offset 44
    let tag_bytes: [u8; 32] = stealth_tag.to_be_bytes();
    for i in 0..32 {
        hash_bytes[44 + i] = tag_bytes[i];
    }

    // nonce (8 bytes, big-endian) at offset 76
    let nonce_bytes: [u8; 8] = (nonce as Field).to_be_bytes();
    for i in 0..8 {
        hash_bytes[76 + i] = nonce_bytes[i];
    }

    sha256_to_field(hash_bytes)
}
