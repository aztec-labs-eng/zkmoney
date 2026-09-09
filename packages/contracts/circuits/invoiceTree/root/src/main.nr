//! The proof the escrow verifies.
//!
//! One recursive verification of the tree's single top claim, plus everything the tree could not
//! do: the RSA signature over the header, the equality of the finished body hash with `bh=`, and
//! the scoring pass whose features are global to the whole candidate set.
//!
//! Its output is `InvoiceClaim`, unchanged, in the order `paylink_note::invoice_public_inputs`
//! reads positionally. That layout is the contract with the escrow and does not move.
//!
//! Budget, against the 1.8M wasm32 ceiling measured in Chromium. Every figure measured with
//! `bb gates` at bb 5.2.0-nightly.20260807:
//!
//!    683,433   one recursive UltraHonk verification, `CLAIM_FIELDS` public inputs
//!    165,310   `invoice_dkim::verify_dkim`, its cost inside this circuit
//!     ~14,400   replaying the candidate list and the root-shape equalities
//!    159,144   global feature extraction and scoring at MAX_CANDIDATES = 32
//!  ---------
//!  1,022,287   leaving ~480k under the 1.5M working ceiling, ~780k under the wall.
//!
//! The destination costs the root almost nothing: the leaves read it and `fold` merged it, so what
//! lands here is one Poseidon2 over a pair the state already holds. The signature lane is in; with
//! the scoring pass still stubbed, the whole circuit measures 857,066.
//!
//! `MAX_CANDIDATES` is what that budget bought. At 64 the scoring pass alone measures 1,134,672
//! and the root totals 2,017,466 — over the wall, and no amount of splitting the BODY fixes it,
//! because the cost is in the candidate count. Splitting the SCORING off into its own circuit does
//! not fix it either: a second verification costs 683k, so the pair still lands over.

mod score;
mod tests;

use invoice_claim::{
    assert_root_shape,
    candidate::{CandidateRecord, CAND_CHAIN_SEED, replay},
    inflate,
    MAX_CANDIDATES,
    pack_digest,
    RangeClaim,
    recursion::{ChildProof, verify_child},
    refscan,
};
use invoice_dkim::{DkimWitness, verify_dkim};

/// Smallest score gap, in classifier fixed point, between the winner and the best DIFFERENT
/// amount. Below this the body is too ambiguous to pay from. Matches `zkEmail`.
global MIN_MARGIN: i32 = 100;

/// Hash of the interior-leaf circuit's verification key, as bb reports it for a
/// `noir-recursive-no-zk` child.
///
/// Compiled in HERE and nowhere else in the tree, because only the root is outside the set of
/// circuits it admits — a node holding its own key hash would hash to something different. It is
/// the last thing the tree pins: every other check says two claims agree, and this says which
/// circuits were allowed to make them.
///
/// Recompiling any of the three moves its hash, and the tree then fails here rather than at the
/// door. `test/tree/vk.node.test.ts` in `mail-extension` mirrors these three and compares them
/// against the compiled circuits, so the drift is named before a proof is attempted.
global LEAF_VK_HASH: Field =
    0x0ca6f097cdba1d11176a327cf519620a15c53154093c8b89cb90a0c5aa733623;

/// Hash of the final-leaf circuit's verification key. Same argument.
global FINAL_LEAF_VK_HASH: Field =
    0x134a01a034e58b2fbeed997bf74f25309e9d4f01397695a525b788b29f8656ba;

/// Hash of the aggregation node circuit's verification key. Same argument.
global NODE_VK_HASH: Field =
    0x1483cc6dd2de0f3c6577253cd65ef8b461e936b64f15c197f22723acb640d57a;

/// What the proof asserts about one DKIM-signed invoice.
///
/// Flattened into the proof's public inputs in declaration order, so the on-chain verifier reads
/// them positionally: [payee_domain_hash, amount, currency, reference, nullifier, signer_key_hash,
/// iban_hash]. Byte-for-byte the struct `zkEmail/src/main.nr` returns; the split must not move it.
pub struct InvoiceClaim {
    pub payee_domain_hash: Field,
    pub amount: Field,
    pub currency: Field,
    pub reference: Field,
    pub nullifier: Field,
    pub signer_key_hash: Field,
    pub iban_hash: Field,
}

/// Prove that the named sender DKIM-signed this invoice and that `amount` is its payable total.
///
/// `tree` is the single claim covering the whole body — a node's when the body took more than one
/// chunk, a leaf's when it did not. The two are the same type, so this circuit does not branch.
///
/// `now` is the only supplied public input: every other number here is derived from the tree or
/// from the signature.
fn main(
    now: pub u64,
    tree: RangeClaim,
    tree_proof: ChildProof,
    dkim_witness: DkimWitness,
    candidates: [CandidateRecord; MAX_CANDIDATES],
) -> pub InvoiceClaim {
    verify_child(tree, tree_proof);
    let body_len = assert_root_shape(tree, LEAF_VK_HASH, FINAL_LEAF_VK_HASH, NODE_VK_HASH);

    let verified = verify_dkim(dkim_witness, now);
    assert(tree.body_digest == pack_digest(verified.body_hash), "body hash does not match bh=");
    // The tree covers `[0, body_len)` and the final leaf padded its SHA with that same length, so
    // the digest above is over exactly the bytes the tree scanned. Nothing else pins the two
    // together.
    assert(body_len != 0, "signed body is empty");

    // Opening the chain is what turns a commitment carried through the tree back into the set the
    // global features need. `replay` re-derives it under the same rule the leaves built it with,
    // and rejects a reordered or repeated offset.
    assert(
        replay(CAND_CHAIN_SEED, candidates, tree.cand_count) == tree.cand_chain_out,
        "candidate list does not open the tree's chain",
    );

    // `assert_root_shape` closed the cursor's near end; this is its far one.
    inflate::finalize(tree.inflate_bit_out);

    let picked = score::pick(candidates, tree.cand_count, tree.max_minor);
    assert(picked.margin >= MIN_MARGIN, "payable total is ambiguous");

    InvoiceClaim {
        payee_domain_hash: verified.payee_domain_hash,
        amount: picked.amount,
        currency: picked.currency,
        reference: refscan::finalize(tree.ref_state_out),
        nullifier: verified.nullifier,
        signer_key_hash: verified.signer_key_hash,
        // The leaves read it from the bytes and `fold` merged their readings; this refuses a body
        // that named no account under a label, or named two.
        iban_hash: invoice_destination::finalize(tree.dest),
    }
}
