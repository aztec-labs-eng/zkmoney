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
use invoice_claim::{
    CLAIM_FIELDS,
    deserialize,
    RangeClaim,
    recursion::{LEAF_PROOF_SIZE, LeafKeys, VKEY_SIZE},
};

/// A slot's claim followed by its proof.
pub global SLOT_CAPSULE_FIELDS: u32 = CLAIM_FIELDS + LEAF_PROOF_SIZE;

/// Every verification key, in the order `LeafKeys` names them.
pub global KEYS_CAPSULE_FIELDS: u32 = 3 * VKEY_SIZE;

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
