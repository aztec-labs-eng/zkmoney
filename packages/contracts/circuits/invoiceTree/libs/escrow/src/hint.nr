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
use crate::attachment::{
    INFLATE_CLAIM_FIELDS, MAX_PAGE_LEAVES, OBJECTS_CLAIM_FIELDS, PAGE_LEAF_FIELDS,
};
use invoice_claim::{
    CLAIM_FIELDS,
    deserialize,
    RangeClaim,
    recursion::{AttachmentKeys, LEAF_PROOF_SIZE, LeafKeys, VKEY_SIZE},
};

/// A slot's claim followed by its proof.
pub global SLOT_CAPSULE_FIELDS: u32 = CLAIM_FIELDS + LEAF_PROOF_SIZE;

/// Every verification key: the three leaf keys in `LeafKeys` order, then the three attachment keys
/// in `AttachmentKeys` order. A body with no attachment carries zeros in the second half.
pub global KEYS_CAPSULE_FIELDS: u32 = 6 * VKEY_SIZE;

/// The attachment's proofs, one capsule each, above any leaf slot a body can reach.
pub global ATTACHMENT_CAPSULE_BASE: Field = 0x10000;
pub global INFLATE_CAPSULE_FIELDS: u32 = INFLATE_CLAIM_FIELDS + LEAF_PROOF_SIZE;
pub global PAGE_LEAF_CAPSULE_FIELDS: u32 = PAGE_LEAF_FIELDS + LEAF_PROOF_SIZE;
pub global OBJECTS_CAPSULE_FIELDS: u32 = OBJECTS_CLAIM_FIELDS + LEAF_PROOF_SIZE;

/// Where the two keys sit. Slot 1 so a zero slot is never a valid read.
pub global KEYS_CAPSULE_SLOT: Field = 1;

/// Where slot `s` of batch `b` sits: one capsule a slot, laid out in leaf order.
pub global SLOT_CAPSULE_BASE: Field = 2;

pub fn slot_capsule_slot(batch_index: u32, slot: u32, batch_width: u32) -> Field {
    SLOT_CAPSULE_BASE + (batch_index * batch_width + slot) as Field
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

/// The attachment keys, from the second half of the keys capsule.
pub unconstrained fn attachment_keys(
    escrow: AztecAddress,
    inflate_hash: Field,
    page_hash: Field,
    objects_hash: Field,
) -> AttachmentKeys {
    let flat: [Field; KEYS_CAPSULE_FIELDS] =
        capsules::load(escrow, KEYS_CAPSULE_SLOT, AztecAddress::zero()).unwrap();

    let mut inflate: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    let mut page: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    let mut objects: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    for i in 0..VKEY_SIZE {
        inflate[i] = flat[3 * VKEY_SIZE + i];
        page[i] = flat[4 * VKEY_SIZE + i];
        objects[i] = flat[5 * VKEY_SIZE + i];
    }
    AttachmentKeys { inflate, inflate_hash, page, page_hash, objects, objects_hash }
}

/// The inflate proof and its public inputs.
pub unconstrained fn inflate_slot(
    escrow: AztecAddress,
) -> ([Field; INFLATE_CLAIM_FIELDS], [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; INFLATE_CAPSULE_FIELDS] =
        capsules::load(escrow, ATTACHMENT_CAPSULE_BASE, AztecAddress::zero()).unwrap();
    split::<INFLATE_CLAIM_FIELDS>(flat)
}

/// Page leaf `i`'s proof and its public inputs, in attachment order across every page.
pub unconstrained fn page_leaf_slot(
    escrow: AztecAddress,
    i: u32,
) -> ([Field; PAGE_LEAF_FIELDS], [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; PAGE_LEAF_CAPSULE_FIELDS] =
        capsules::load(escrow, ATTACHMENT_CAPSULE_BASE + 1 + i as Field, AztecAddress::zero())
            .unwrap();
    split::<PAGE_LEAF_FIELDS>(flat)
}

/// The objects proof and its public inputs.
pub unconstrained fn objects_slot(
    escrow: AztecAddress,
) -> ([Field; OBJECTS_CLAIM_FIELDS], [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; OBJECTS_CAPSULE_FIELDS] = capsules::load(
        escrow,
        ATTACHMENT_CAPSULE_BASE + 1 + MAX_PAGE_LEAVES as Field,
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

/// One slot of one batch: the claim, and the proof of it.
pub unconstrained fn leaf_slot(
    escrow: AztecAddress,
    batch_index: u32,
    slot: u32,
    batch_width: u32,
) -> (RangeClaim, [Field; LEAF_PROOF_SIZE]) {
    let flat: [Field; SLOT_CAPSULE_FIELDS] = capsules::load(
        escrow,
        slot_capsule_slot(batch_index, slot, batch_width),
        AztecAddress::zero(),
    )
        .unwrap();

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

/// One whole batch, in the shape `fold_batch` takes.
///
/// Every slot is read, including those a short last batch does not count: a verification is
/// unconditional work, so the wallet repeats a leaf it already proved into the spare ones.
pub unconstrained fn batch<let N: u32>(
    escrow: AztecAddress,
    batch_index: u32,
) -> ([RangeClaim; N], [[Field; LEAF_PROOF_SIZE]; N]) {
    let (first_claim, first_proof) = leaf_slot(escrow, batch_index, 0, N);
    let mut claims = [first_claim; N];
    let mut proofs = [first_proof; N];
    for i in 1..N {
        let (claim, proof) = leaf_slot(escrow, batch_index, i, N);
        claims[i] = claim;
        proofs[i] = proof;
    }
    (claims, proofs)
}
