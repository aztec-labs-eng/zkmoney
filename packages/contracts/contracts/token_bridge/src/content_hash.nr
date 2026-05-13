use aztec::protocol::{
    address::{AztecAddress, EthAddress},
    hash::sha256_to_field,
    traits::ToField,
};

// All cross-chain hashes follow oxide's content_hash spec byte-for-byte.
// Source of truth:
//   - oxide/yarn-project/tee/src/oxide/content_hash.ts
//   - oxide/noir-projects/asserted_token_contract/src/content_hash.nr
// Parity is enforced by parity_tests.nr against
// packages/l1-bridge/test/oxide-parity.vectors.json.

/// Constant secret for the NO_SECRET design.
///
/// `compute_secret_hash(CONSTANT_SECRET)` must equal the L1 portal's
/// `CONSTANT_SECRET_HASH` (0x1f8eff65d91ed781c2e7a28a2ff99b7f7506b7293121b5ffcf3cd339c84d2250).
/// Security comes from `content_hash` binding, not from per-message secret
/// knowledge.
pub global CONSTANT_SECRET: Field = 0;

/// Oxide-specific domain separator. Bytes spell "OXIDE_BRIDGE_V1\0" so future
/// reviewers can eyeball the layout. Do not reuse this value for any other hash
/// in the project -- that is what domain separators are for.
global DOMAIN_MAGIC: [u8; 16] = [
    0x4f, 0x58, 0x49, 0x44, 0x45, 0x5f, 0x42, 0x52, 0x49, 0x44, 0x47, 0x45, 0x5f, 0x56, 0x31, 0x00,
];

/// Binds a shared secret to a specific recipient. The resulting tag is a public
/// commitment -- it is safe for the depositor to compute on L1 and for tests or
/// a TS mirror to compute out-of-circuit.
///
/// Layout (64 bytes): `shared_secret(32) || recipient(32)`
pub fn compute_stealth_tag(shared_secret: Field, recipient: AztecAddress) -> Field {
    let mut bytes: [u8; 64] = [0; 64];
    let secret_bytes: [u8; 32] = shared_secret.to_be_bytes();
    let recipient_bytes: [u8; 32] = recipient.to_field().to_be_bytes();
    for i in 0..32 {
        bytes[i] = secret_bytes[i];
        bytes[i + 32] = recipient_bytes[i];
    }
    sha256_to_field(bytes)
}

/// The `recipient_hash` the depositor passes to the L1 portal must be derived
/// from this exact formula. The TS helper in `packages/l1-bridge/src/hash.ts`
/// and oxide's TS / Solidity mirrors must be byte-for-byte identical, pinned by
/// the shared test vector fixture.
///
/// Layout (112 bytes): `DOMAIN_MAGIC(16) || chain_id(32) || portal(32) || stealth_tag(32)`
///
/// Field widths are 32-byte field-aligned -- `chain_id` is NOT 8-byte packed,
/// `portal` is NOT 20-byte packed. `EthAddress::to_field().to_be_bytes::<32>()`
/// left-pads the 20-byte address with zeros, matching Solidity ABI encoding of
/// `address` into a 32-byte slot.
pub fn compute_stealth_recipient_hash(
    shared_secret: Field,
    recipient: AztecAddress,
    portal: EthAddress,
    l1_chain_id: Field,
) -> Field {
    let stealth_tag = compute_stealth_tag(shared_secret, recipient);

    let mut bytes: [u8; 112] = [0; 112];
    let chain_bytes: [u8; 32] = l1_chain_id.to_be_bytes();
    let portal_bytes: [u8; 32] = portal.to_field().to_be_bytes();
    let tag_bytes: [u8; 32] = stealth_tag.to_be_bytes();
    for i in 0..16 {
        bytes[i] = DOMAIN_MAGIC[i];
    }
    for i in 0..32 {
        bytes[i + 16] = chain_bytes[i];
        bytes[i + 48] = portal_bytes[i];
        bytes[i + 80] = tag_bytes[i];
    }
    sha256_to_field(bytes)
}

/// L1 -> L2 claim message content hash. Must match the L1 portal's
/// `sha256ToField(abi.encodeWithSignature("claim(bytes32,uint256)", recipientHash, amount))`
/// byte-for-byte.
///
/// Layout (68 bytes): `selector(4) || recipient_hash(32) || amount(32)`
/// `selector = keccak256("claim(bytes32,uint256)")[0:4]`
pub fn get_claim_content_hash(recipient_hash: Field, amount: u128) -> Field {
    let mut hash_bytes: [u8; 68] = [0; 68];
    let recipient_bytes: [u8; 32] = recipient_hash.to_be_bytes();
    let amount_bytes: [u8; 32] = (amount as Field).to_be_bytes();

    let selector = comptime { keccak256::keccak256("claim(bytes32,uint256)".as_bytes(), 22) };

    for i in 0..4 {
        hash_bytes[i] = selector[i];
    }
    for i in 0..32 {
        hash_bytes[i + 4] = recipient_bytes[i];
        hash_bytes[i + 36] = amount_bytes[i];
    }

    sha256_to_field(hash_bytes)
}

/// L2 -> L1 withdraw message content hash. Must match the L1 portal's
/// `sha256ToField(abi.encodeWithSignature("withdraw(address,uint256)", recipient, amount))`
/// byte-for-byte. Oxide drops the legacy `caller_on_l1` trailing zero block --
/// the L1 portal's `withdraw` is permissionless (relayer-driven).
///
/// Layout (68 bytes): `selector(4) || l1_recipient(32) || amount(32)`
/// `selector = keccak256("withdraw(address,uint256)")[0:4]`
pub fn get_withdraw_content_hash(l1_recipient: EthAddress, amount: u128) -> Field {
    let mut hash_bytes: [u8; 68] = [0; 68];
    let recipient_bytes: [u8; 32] = l1_recipient.to_field().to_be_bytes();
    let amount_bytes: [u8; 32] = (amount as Field).to_be_bytes();

    let selector = comptime { keccak256::keccak256("withdraw(address,uint256)".as_bytes(), 25) };

    for i in 0..4 {
        hash_bytes[i] = selector[i];
    }
    for i in 0..32 {
        hash_bytes[i + 4] = recipient_bytes[i];
        hash_bytes[i + 36] = amount_bytes[i];
    }

    sha256_to_field(hash_bytes)
}

/// L1 -> L2 signer-registration message content hash. Must match the L1
/// portal's
/// `sha256ToField(abi.encodeWithSignature("register_signer(address,bytes32,bytes32)", tee, x, y))`
/// byte-for-byte.
///
/// Layout (100 bytes): `selector(4) || tee(32) || pub_key_x(32) || pub_key_y(32)`
/// `selector = keccak256("register_signer(address,bytes32,bytes32)")[0:4]`
///
/// Phase A.2 promoted this from the RED stub to the real implementation; the
/// L2 `consume_signer_registration` body stays unimplemented until Phase B.
pub fn get_register_signer_content_hash(
    tee: EthAddress,
    pub_key_x: Field,
    pub_key_y: Field,
) -> Field {
    let mut hash_bytes: [u8; 100] = [0; 100];
    let tee_bytes: [u8; 32] = tee.to_field().to_be_bytes();
    let x_bytes: [u8; 32] = pub_key_x.to_be_bytes();
    let y_bytes: [u8; 32] = pub_key_y.to_be_bytes();

    let selector = comptime {
        keccak256::keccak256("register_signer(address,bytes32,bytes32)".as_bytes(), 40)
    };

    for i in 0..4 {
        hash_bytes[i] = selector[i];
    }
    for i in 0..32 {
        hash_bytes[i + 4] = tee_bytes[i];
        hash_bytes[i + 36] = x_bytes[i];
        hash_bytes[i + 68] = y_bytes[i];
    }

    sha256_to_field(hash_bytes)
}
