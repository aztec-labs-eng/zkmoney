//! The leaves a fold call verifies, and the keys it verifies them against, read from capsules the
//! transaction request carries rather than passed as arguments.
//!
//! # Why not arguments
//!
//! A private function hashes every argument into its own `args_hash`, and a leaf slot is 459 fields
//! of which 410 are the proof. That hashing was about 4,700 gates of a slot's 16,002, for numbers no
//! caller states anything about. It cannot be avoided while the leaves are arguments: the callee must
//! hash its own, and a nested caller would have to hash them again — worse, every batch's arguments
//! would have to sit inside its caller's, which is quadratic in the batch count.
//!
//! Nothing is weakened by moving them out. `verify_leaf` passes the CLAIM as the proof's public
//! inputs, and the claims are what the fold reads and the escrow states; the proof is only a witness
//! satisfying them, prover-chosen whichever way it arrives. A hinted claim must still be the public
//! inputs of a real leaf proof, and a hinted key must still commit to the hash the registry
//! admitted. So what moves is exactly the data a verification already pins.
//!
//! # Why capsules and not a live oracle
//!
//! PXE re-executes the private functions when it proves, so a hook answering per call could answer
//! differently between simulating and proving, and the proof would be of a different set than the one
//! the wallet checked. A capsule rides inside the transaction request and is fixed for it.

use aztec::{oracle::capsules, protocol::address::AztecAddress};
use crate::attachment::{INFLATE_CLAIM_FIELDS, MAX_PAGE_ROOTS, OBJECTS_CLAIM_FIELDS};
use invoice_page::PAGE_CLAIM_FIELDS;
use invoice_claim::{
    CLAIM_FIELDS,
    deserialize,
    RangeClaim,
    recursion::{AttachmentKeys, LEAF_PROOF_SIZE, LeafKeys, VKEY_SIZE},
    reduce::fold_batch,
    serialize,
};

/// A slot's claim followed by its proof.
pub global SLOT_CAPSULE_FIELDS: u32 = CLAIM_FIELDS + LEAF_PROOF_SIZE;

/// Every verification key: the three leaf keys in `LeafKeys` order, then the four attachment keys
/// in `AttachmentKeys` order. A body with no attachment carries zeros past the third.
pub global KEYS_CAPSULE_FIELDS: u32 = 7 * VKEY_SIZE;

/// The attachment's proofs, one capsule each, above any leaf slot a body can reach. A page root's
/// capsule leads with its kind: 1 for a node's proof, 0 for a leaf's.
pub global ATTACHMENT_CAPSULE_BASE: Field = 0x10000;
pub global INFLATE_CAPSULE_FIELDS: u32 = INFLATE_CLAIM_FIELDS + LEAF_PROOF_SIZE;
pub global PAGE_ROOT_CAPSULE_FIELDS: u32 = 1 + PAGE_CLAIM_FIELDS + LEAF_PROOF_SIZE;
pub global OBJECTS_CAPSULE_FIELDS: u32 = OBJECTS_CLAIM_FIELDS + LEAF_PROOF_SIZE;

/// Where the two keys sit. Slot 1 so a zero slot is never a valid read.
pub global KEYS_CAPSULE_SLOT: Field = 1;

/// Where leaf `i` sits: one capsule a leaf, in body order.
pub global SLOT_CAPSULE_BASE: Field = 2;

pub fn slot_capsule_slot(leaf: u32) -> Field {
    SLOT_CAPSULE_BASE + leaf as Field
}

/// The leaf keys, held to the hashes the escrow's registry admitted.
///
/// The hashes are arguments and the keys are not, which is the point: `assert_admitted` — run by
/// `fold_batch` — is what makes a wrong key unusable, so the key itself need not be stated.
pub unconstrained fn leaf_keys(
    escrow: AztecAddress,
    interior_hash: Field,
    final_leaf_hash: Field,
    base64_hash: Field,
) -> LeafKeys {
    let flat: [Field; KEYS_CAPSULE_FIELDS] =
        capsules::load(escrow, KEYS_CAPSULE_SLOT, AztecAddress::zero()).unwrap();

    let mut interior: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    let mut final_leaf: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    let mut base64: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    for i in 0..VKEY_SIZE {
        interior[i] = flat[i];
        final_leaf[i] = flat[VKEY_SIZE + i];
        base64[i] = flat[2 * VKEY_SIZE + i];
    }

    LeafKeys { interior, interior_hash, final_leaf, final_leaf_hash, base64, base64_hash }
}

/// The attachment keys, from the keys capsule past the leaf keys.
pub unconstrained fn attachment_keys(
    escrow: AztecAddress,
    inflate_hash: Field,
    page_hash: Field,
    objects_hash: Field,
    node_hash: Field,
) -> AttachmentKeys {
    let flat: [Field; KEYS_CAPSULE_FIELDS] =
        capsules::load(escrow, KEYS_CAPSULE_SLOT, AztecAddress::zero()).unwrap();

    let mut inflate: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    let mut page: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    let mut objects: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    let mut node: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    for i in 0..VKEY_SIZE {
        inflate[i] = flat[3 * VKEY_SIZE + i];
        page[i] = flat[4 * VKEY_SIZE + i];
        objects[i] = flat[5 * VKEY_SIZE + i];
        node[i] = flat[6 * VKEY_SIZE + i];
    }
    AttachmentKeys {
        inflate,
        inflate_hash,
        page,
        page_hash,
        objects,
        objects_hash,
        node,
        node_hash,
    }
}

/// The inflate proof and its public inputs.
pub unconstrained fn inflate_slot(
    escrow: AztecAddress,
) -> ([Field; INFLATE_CLAIM_FIELDS], [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; INFLATE_CAPSULE_FIELDS] =
        capsules::load(escrow, ATTACHMENT_CAPSULE_BASE, AztecAddress::zero()).unwrap();
    split::<INFLATE_CLAIM_FIELDS>(flat)
}

/// Page root `i`: whether it is a node's proof, its public inputs and the proof, in attachment
/// order across every page.
pub unconstrained fn page_root_slot(
    escrow: AztecAddress,
    i: u32,
) -> (bool, [Field; PAGE_CLAIM_FIELDS], [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; PAGE_ROOT_CAPSULE_FIELDS] =
        capsules::load(escrow, ATTACHMENT_CAPSULE_BASE + 1 + i as Field, AztecAddress::zero())
            .unwrap();
    let mut rest: [Field; PAGE_CLAIM_FIELDS + LEAF_PROOF_SIZE] = [0; PAGE_CLAIM_FIELDS + LEAF_PROOF_SIZE];
    for j in 0..PAGE_CLAIM_FIELDS + LEAF_PROOF_SIZE {
        rest[j] = flat[1 + j];
    }
    let (claim, proof) = split::<PAGE_CLAIM_FIELDS>(rest);
    (flat[0] == 1, claim, proof)
}

/// The objects proof and its public inputs.
pub unconstrained fn objects_slot(
    escrow: AztecAddress,
) -> ([Field; OBJECTS_CLAIM_FIELDS], [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; OBJECTS_CAPSULE_FIELDS] = capsules::load(
        escrow,
        ATTACHMENT_CAPSULE_BASE + 1 + MAX_PAGE_ROOTS as Field,
        AztecAddress::zero(),
    )
        .unwrap();
    split::<OBJECTS_CLAIM_FIELDS>(flat)
}

fn split<let N: u32>(flat: [Field; N + LEAF_PROOF_SIZE]) -> ([Field; N], [Field; LEAF_PROOF_SIZE]) {
    let mut inputs: [Field; N] = [0; N];
    let mut proof: [Field; LEAF_PROOF_SIZE] = [0; LEAF_PROOF_SIZE];
    for i in 0..N {
        inputs[i] = flat[i];
    }
    for i in 0..LEAF_PROOF_SIZE {
        proof[i] = flat[N + i];
    }
    (inputs, proof)
}

/// Leaf `i` of the body: the claim, and the proof of it.
pub unconstrained fn leaf_slot(
    escrow: AztecAddress,
    leaf: u32,
) -> (RangeClaim, [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; SLOT_CAPSULE_FIELDS] =
        capsules::load(escrow, slot_capsule_slot(leaf), AztecAddress::zero()).unwrap();

    let mut claim: [Field; CLAIM_FIELDS] = [0; CLAIM_FIELDS];
    for i in 0..CLAIM_FIELDS {
        claim[i] = flat[i];
    }
    let mut proof: [Field; LEAF_PROOF_SIZE] = [0; LEAF_PROOF_SIZE];
    for i in 0..LEAF_PROOF_SIZE {
        proof[i] = flat[CLAIM_FIELDS + i];
    }

    (deserialize(claim), proof)
}

/// Leaves `first..first + N`, in the shape `fold_batch` takes. A fold call's width is a power of
/// two chosen so the body's leaves fill every slot, so nothing here is padding.
pub unconstrained fn batch<let N: u32>(
    escrow: AztecAddress,
    first: u32,
) -> ([RangeClaim; N], [[Field; LEAF_PROOF_SIZE]; N]) {
    let (first_claim, first_proof) = leaf_slot(escrow, first);
    let mut claims = [first_claim; N];
    let mut proofs = [first_proof; N];
    for i in 1..N {
        let (claim, proof) = leaf_slot(escrow, first + i);
        claims[i] = claim;
        proofs[i] = proof;
    }
    (claims, proofs)
}

/// One fold call's work: leaves `first..first + W` verified against the admitted keys and folded
/// onto `carry`. Every hinted value is one a verification pins: `fold_batch` holds each key to the
/// hash the registry admitted and each claim to a proof of it, so a wrong hint has no witness.
pub fn fold_slots<let W: u32>(
    escrow: AztecAddress,
    carry: [Field; CLAIM_FIELDS],
    have_carry: bool,
    first: u32,
    leaf_vkey_hash: Field,
    final_leaf_vkey_hash: Field,
    base64_vkey_hash: Field,
) -> [Field; CLAIM_FIELDS] {
    // Safety: as above.
    let (claims, proofs) = unsafe { batch::<W>(escrow, first) };
    // Safety: as above; `assert_admitted` holds each key to its hash before a proof is read.
    let keys = unsafe { leaf_keys(escrow, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash) };
    serialize(fold_batch(deserialize(carry), have_carry, claims, proofs, W, keys))
}
