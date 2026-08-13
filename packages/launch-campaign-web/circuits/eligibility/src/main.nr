// Private eligibility proof for the launch campaign.
//
// A single Merkle tree commits every eligible (category, address) pair as a leaf
// H(category, address). One proof covers one (category, address): the circuit verifies a
// secp256k1 signature, binds it to the address, asserts H(category, address) is in the committed
// tree, and emits a nullifier H(DOMAIN_SEPARATOR, signature). A user eligible under several
// categories generates one proof per category.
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
    // 1. The signature must be valid for the supplied public key + message.
    assert(
        verify_signature(pub_key_x, pub_key_y, signature, message_hash),
        "invalid secp256k1 signature",
    );

    // 2. The address must be the one derived from the key that signed.
    assert(
        address == address_from_pubkey(pub_key_x, pub_key_y),
        "address does not match public key",
    );

    // 3. H(category, address) must be in the committed tree.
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
// Tests. Vectors are a real secp256k1 signature over the EIP-191 digest of the campaign message
// (private key 0x1111...1111); T_ADDRESS is the keccak-derived ETH address of that key
// (0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a). The parity test pins values computed off-chain
// with @zkpassport/poseidon2; the other trees are built from the circuit's own hashing.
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
    224, 197, 46, 12, 128, 134, 109, 205, 148, 232, 156, 100, 109, 211, 235, 88, 90, 32, 170, 27,
    20, 239, 143, 241, 224, 137, 221, 177, 82, 43, 231, 243, 15, 251, 101, 28, 122, 197, 148, 230,
    155, 73, 154, 115, 5, 48, 83, 159, 31, 226, 117, 171, 252, 82, 66, 115, 28, 104, 17, 175, 159,
    255, 94, 38,
];
global T_MSG_HASH: [u8; 32] = [
    253, 221, 182, 23, 232, 138, 240, 137, 206, 191, 110, 5, 2, 228, 126, 67, 166, 53, 80, 98, 141,
    90, 132, 63, 60, 169, 133, 152, 203, 33, 125, 153,
];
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
            == 7218992220862789219445271793808706614448200814979005297118249382973534129242,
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
            T_MSG_HASH,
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
            T_MSG_HASH,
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
        T_MSG_HASH,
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
        T_MSG_HASH,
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
        T_MSG_HASH,
        z,
        bits,
    );
}
