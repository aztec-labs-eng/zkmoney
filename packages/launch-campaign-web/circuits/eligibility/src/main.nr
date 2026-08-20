// Private eligibility proof for the launch campaign.
//
// A single Merkle tree commits every eligible (category, address) pair as a leaf
// H(category, address). One proof covers one (category, address): the circuit verifies a
// secp256k1 signature over the pinned EIP-191 digest of the campaign message, binds it to the
// address, asserts H(category, address) is in the committed tree, and emits a nullifier
// H(DOMAIN_SEPARATOR, signature). A user eligible under several categories generates one proof
// per category.
//
//   Public inputs : merkle_root, category
//   Public output : nullifier
//   Private       : address, signature, pub_key_x/y, message_hash, Merkle path
//
// The verifier checks merkle_root against the latest generated tree root and dedupes the
// (category, nullifier) pair.
//
// Hashing is Poseidon2 (poseidon v0.3.0), which produces identical field values to
// @zkpassport/poseidon2 off-chain, so a root/path built in TypeScript (lib/eligibility/imt.ts)
// verifies here. TREE_DEPTH mirrors lib/eligibility/constants.ts.

use keccak256::keccak256;
use poseidon::poseidon2::Poseidon2;
use std::ecdsa_secp256k1::verify_signature;

global TREE_DEPTH: u32 = 16;

// keccak256("zkmoney.eligibility.nullifier.v1") mod p_bn254.
global DOMAIN_SEPARATOR: Field =
    15933627273728771157097423285708830975907896828959796420780278569037500211443;

// EIP-191 digest of SIGN_MESSAGE (lib/eligibility/constants.ts). Changing the message means
// regenerating this constant and the committed artifact.
global EXPECTED_MESSAGE_HASH: [u8; 32] = [
    253, 167, 164, 191, 152, 41, 134, 48, 250, 46, 228, 130, 9, 207, 184, 172, 61, 96, 202, 56, 73,
    154, 124, 225, 233, 91, 78, 52, 84, 81, 114, 54,
];

fn main(
    merkle_root: pub Field,
    category: pub Field,
    address: Field,
    signature: [u8; 64],
    pub_key_x: [u8; 32],
    pub_key_y: [u8; 32],
    message_hash: [u8; 32],
    merkle_path: [Field; TREE_DEPTH],
    merkle_index_bits: [bool; TREE_DEPTH],
) -> pub Field {
    // 1. The signature must be over the campaign message, not just any digest: without this pin,
    //    any public signature by the key (every on-chain tx) would prove eligibility.
    assert(message_hash == EXPECTED_MESSAGE_HASH, "signature is not over the campaign message");

    // 2. The signature must be valid for the supplied public key + message.
    assert(
        verify_signature(pub_key_x, pub_key_y, signature, message_hash),
        "invalid secp256k1 signature",
    );

    // 3. The address must be the one derived from the key that signed.
    assert(
        address == address_from_pubkey(pub_key_x, pub_key_y),
        "address does not match public key",
    );

    // 4. H(category, address) must be in the committed tree.
    let leaf = hash_2(category, address);
    let root = compute_merkle_root(leaf, merkle_index_bits, merkle_path);
    assert(root == merkle_root, "address not eligible for category");

    compute_nullifier(signature)
}

// ETH address (last 20 bytes of keccak256(pub_key_x || pub_key_y)) as a field.
fn address_from_pubkey(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) -> Field {
    let mut pubkey: [u8; 64] = [0; 64];
    for i in 0..32 {
        pubkey[i] = pub_key_x[i];
        pubkey[32 + i] = pub_key_y[i];
    }
    let hash = keccak256(pubkey, 64);
    let mut acc: Field = 0;
    for i in 12..32 {
        acc = acc * 256 + hash[i] as Field;
    }
    acc
}

// Poseidon2 2-to-1 compression (matches @zkpassport/poseidon2 poseidon2Hash).
fn hash_2(left: Field, right: Field) -> Field {
    Poseidon2::hash([left, right], 2)
}

fn compute_merkle_root(
    leaf: Field,
    indices: [bool; TREE_DEPTH],
    path: [Field; TREE_DEPTH],
) -> Field {
    let mut current = leaf;
    for i in 0..TREE_DEPTH {
        let sibling = path[i];
        let left = if indices[i] { sibling } else { current };
        let right = if indices[i] { current } else { sibling };
        current = hash_2(left, right);
    }
    current
}

// nullifier = Poseidon2(DOMAIN_SEPARATOR, sig): pack the 64-byte signature into four 16-byte
// field chunks and hash them with the domain separator.
//
// Deriving from the signature makes the nullifier deterministic per signature, not per address:
// ECDSA lets the signer pick the nonce, so a key holder using a custom signer can mint distinct
// valid signatures over the same message and thus distinct nullifiers. That is an accepted
// trade-off for this campaign: every major wallet signs deterministically (RFC 6979), and the
// claim only gates early access to zk.money. Nullifier determinism here is a UX property (normal
// wallet users can't double-claim), not a strict security property.
fn compute_nullifier(signature: [u8; 64]) -> Field {
    let mut chunks: [Field; 4] = [0; 4];
    for c in 0..4 {
        let mut chunk: Field = 0;
        for i in 0..16 {
            chunk = chunk * 256 + signature[c * 16 + i] as Field;
        }
        chunks[c] = chunk;
    }
    Poseidon2::hash(
        [DOMAIN_SEPARATOR, chunks[0], chunks[1], chunks[2], chunks[3]],
        5,
    )
}

// ---------------------------------------------------------------------------
// Tests. T_SIGNATURE is a real secp256k1 signature over EXPECTED_MESSAGE_HASH and W_SIGNATURE
// one over W_MSG_HASH (32 bytes of 0xab), both by private key 0x1111...1111; T_ADDRESS is the
// keccak-derived ETH address of that key (0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a). The
// parity test pins values computed off-chain with @zkpassport/poseidon2; the other trees are
// built from the circuit's own hashing.
// ---------------------------------------------------------------------------

global T_PUBKEY_X: [u8; 32] = [
    79, 53, 91, 220, 183, 204, 10, 247, 40, 239, 60, 206, 185, 97, 93, 144, 104, 75, 181, 178, 202,
    95, 133, 154, 176, 240, 183, 4, 7, 88, 113, 170,
];
global T_PUBKEY_Y: [u8; 32] = [
    56, 91, 107, 27, 142, 173, 128, 156, 166, 116, 84, 217, 104, 63, 207, 43, 160, 52, 86, 214, 254,
    44, 74, 190, 43, 7, 240, 251, 219, 178, 241, 193,
];
global T_SIGNATURE: [u8; 64] = [
    205, 181, 73, 249, 194, 225, 217, 224, 41, 105, 193, 194, 24, 26, 63, 186, 62, 153, 24, 186, 83,
    179, 68, 6, 69, 98, 186, 9, 167, 181, 112, 38, 28, 164, 32, 237, 214, 158, 180, 145, 81, 8, 192,
    146, 214, 55, 254, 250, 7, 208, 222, 108, 166, 180, 78, 87, 52, 164, 12, 232, 224, 161, 42, 215,
];
// A valid signature by the same key over W_MSG_HASH instead of the campaign digest.
global W_SIGNATURE: [u8; 64] = [
    91, 132, 120, 219, 122, 202, 92, 230, 28, 176, 90, 150, 174, 26, 130, 246, 61, 60, 246, 142,
    116, 1, 45, 254, 116, 248, 55, 154, 238, 111, 46, 30, 15, 166, 178, 27, 168, 198, 208, 62, 72,
    119, 204, 177, 31, 58, 191, 219, 190, 3, 61, 149, 148, 235, 140, 43, 64, 85, 128, 126, 225, 150,
    75, 29,
];
global W_MSG_HASH: [u8; 32] = [171; 32];
global T_ADDRESS: Field = 147896056361741740851429730701358742406088556330;

// Empty-subtree hash at each level; the sibling list for a leaf at index 0.
fn zero_hashes() -> [Field; TREE_DEPTH] {
    let mut z: [Field; TREE_DEPTH] = [0; TREE_DEPTH];
    for i in 1..TREE_DEPTH {
        z[i] = hash_2(z[i - 1], z[i - 1]);
    }
    z
}

#[test]
fn derives_address_from_public_key() {
    assert(address_from_pubkey(T_PUBKEY_X, T_PUBKEY_Y) == T_ADDRESS);
}

#[test]
fn matches_offchain_poseidon2_values() {
    // Pinned from @zkpassport/poseidon2 (tests/eligibility-tree.test.ts pins the same values).
    assert(
        hash_2(1, T_ADDRESS)
            == 21798046535171009082358737468130292416124926330415424341605492793260020444411,
    );
    assert(
        hash_2(2, T_ADDRESS)
            == 17632654969657918569751257146044654177105484087260847508586606236217816445982,
    );
    assert(
        compute_nullifier(T_SIGNATURE)
            == 18446540441679897329889196622992952050830878484121347127091100538641101703449,
    );
}

#[test]
fn proves_each_category_with_its_own_proof() {
    let z = zero_hashes();
    let leaf0 = hash_2(1, T_ADDRESS);
    let leaf1 = hash_2(2, T_ADDRESS);

    // Two-leaf tree: leaf0 @ index 0, leaf1 @ index 1.
    let mut path0 = z;
    path0[0] = leaf1;
    let bits0: [bool; TREE_DEPTH] = [false; TREE_DEPTH];

    let mut path1 = z;
    path1[0] = leaf0;
    let mut bits1: [bool; TREE_DEPTH] = [false; TREE_DEPTH];
    bits1[0] = true;

    let root = compute_merkle_root(leaf0, bits0, path0);
    assert(compute_merkle_root(leaf1, bits1, path1) == root);

    let n = compute_nullifier(T_SIGNATURE);
    assert(
        main(
            root,
            1,
            T_ADDRESS,
            T_SIGNATURE,
            T_PUBKEY_X,
            T_PUBKEY_Y,
            EXPECTED_MESSAGE_HASH,
            path0,
            bits0,
        )
            == n,
    );
    assert(
        main(
            root,
            2,
            T_ADDRESS,
            T_SIGNATURE,
            T_PUBKEY_X,
            T_PUBKEY_Y,
            EXPECTED_MESSAGE_HASH,
            path1,
            bits1,
        )
            == n,
    );
}

#[test(should_fail_with = "address not eligible for category")]
fn rejects_a_category_the_address_is_not_in() {
    let z = zero_hashes();
    let bits: [bool; TREE_DEPTH] = [false; TREE_DEPTH];
    // One-leaf tree: only H(1, address) is present, but the proof claims category 2.
    let root = compute_merkle_root(hash_2(1, T_ADDRESS), bits, z);

    let _ = main(
        root,
        2,
        T_ADDRESS,
        T_SIGNATURE,
        T_PUBKEY_X,
        T_PUBKEY_Y,
        EXPECTED_MESSAGE_HASH,
        z,
        bits,
    );
}

#[test(should_fail_with = "signature is not over the campaign message")]
fn rejects_a_signature_over_another_digest() {
    let z = zero_hashes();
    let bits: [bool; TREE_DEPTH] = [false; TREE_DEPTH];
    let root = compute_merkle_root(hash_2(1, T_ADDRESS), bits, z);

    // W_SIGNATURE verifies over W_MSG_HASH (this is what any public on-chain tx signature by the
    // key looks like), but the digest is not the campaign message's.
    let _ = main(
        root,
        1,
        T_ADDRESS,
        W_SIGNATURE,
        T_PUBKEY_X,
        T_PUBKEY_Y,
        W_MSG_HASH,
        z,
        bits,
    );
}

#[test(should_fail_with = "invalid secp256k1 signature")]
fn rejects_an_invalid_signature() {
    let z = zero_hashes();
    let bits: [bool; TREE_DEPTH] = [false; TREE_DEPTH];
    let root = compute_merkle_root(hash_2(1, T_ADDRESS), bits, z);

    let mut bad = T_SIGNATURE;
    bad[0] = bad[0] + 1;
    let _ = main(
        root,
        1,
        T_ADDRESS,
        bad,
        T_PUBKEY_X,
        T_PUBKEY_Y,
        EXPECTED_MESSAGE_HASH,
        z,
        bits,
    );
}

#[test(should_fail_with = "address does not match public key")]
fn rejects_a_mismatched_address() {
    let z = zero_hashes();
    let bits: [bool; TREE_DEPTH] = [false; TREE_DEPTH];
    let root = compute_merkle_root(hash_2(1, T_ADDRESS + 1), bits, z);

    // T_ADDRESS + 1 is not the address of T_PUBKEY.
    let _ = main(
        root,
        1,
        T_ADDRESS + 1,
        T_SIGNATURE,
        T_PUBKEY_X,
        T_PUBKEY_Y,
        EXPECTED_MESSAGE_HASH,
        z,
        bits,
    );
}
