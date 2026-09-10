//! What a DKIM-signed invoice claims, decided from its leaves.
//!
//! This is the whole verdict: every leaf proof verified, the leaves reduced to one claim over the
//! body, the RSA signature checked, the finished digest held against `bh=`, and the candidate set
//! scored. It runs inside `PaylinkEmail::deposit_with_invoice` as a MEGA circuit, which is the only
//! reason it can afford to verify the leaves itself — the same verification opcode costs 681,881
//! gates as Ultra and about a twentieth of that as Mega.
//!
//! Budget, measured with `bb gates -s chonk` on the compiled contract function, which is what
//! reports a Mega circuit. Whole private function, escrow's own note, transfer and registry calls
//! included:
//!
//!      71,781   one leaf slot
//!     119,743   four
//!     231,759   eleven
//!     407,783   twenty-two
//!
//! Exactly linear: 16,002 a slot and 55,787 fixed, of which 42,692 is `PaylinkEmail::deposit` with
//! no proof in it at all. Eleven slots against 14,301,570 for the ten UltraHonk joins they replace.
//!
//! What bounds `N` is not the 1.8M wasm32 wall the leaves face — it is ClientIVC's structured
//! trace, whose per-block capacities are fixed ahead of proving. See `TOPOLOGY.md` in the mail
//! extension for the budget and for the argument-hashing lever that moves the slope.
//!
//! # Not provable today
//!
//! `dkim_seam::verify_dkim` and `score::pick` are placeholders that fail against witness data, so
//! no proof can be made through them. Both are other lanes' work and both are named here rather
//! than skipped, so that landing them is a body swap and not a redesign.

pub mod dkim_seam;
pub mod score;

use dkim_seam::{DKIM_WITNESS_FIELDS, verify_dkim};
use invoice_claim::{
    candidate::{CAND_CHAIN_SEED, CAND_RECORD_FIELDS, CandidateRecord, replay, unpack as unpack_candidate},
    CLAIM_FIELDS,
    inflate,
    MAX_CANDIDATES,
    pack_digest,
    recursion::{LEAF_PROOF_SIZE, LeafKeys},
    reduce::reduce,
    refscan,
};

/// Smallest score gap, in classifier fixed point, between the winner and the best DIFFERENT
/// amount. Below this the body is too ambiguous to pay from. Matches `zkEmail`.
global MIN_MARGIN: i32 = 100;

/// What the escrow learns about one DKIM-signed invoice.
///
/// Byte-for-byte the struct `zkEmail/src/main.nr` returns, so a monolithic proof and this
/// reduction say the same thing in the same shape.
pub struct InvoiceClaim {
    pub payee_domain_hash: Field,
    pub amount: Field,
    pub currency: Field,
    pub reference: Field,
    pub nullifier: Field,
    pub signer_key_hash: Field,
    pub iban_hash: Field,
}

/// Arguments the flat candidate list occupies.
pub global CANDIDATE_LIST_FIELDS: u32 = MAX_CANDIDATES * CAND_RECORD_FIELDS;

/// Prove that the named sender DKIM-signed this invoice and that `amount` is its payable total.
///
/// `leaf_count` slots of `claims` are the body's, in offset order; the rest are padding the
/// reduction verifies and ignores. `now` is the instant the signature's expiry is checked against —
/// the escrow bounds it against the L2 head, because this circuit cannot.
///
/// `candidates` is the flat list the leaves' chain opens to; slots past the reduced claim's
/// `cand_count` are ignored by `replay`. There is no payout destination among the arguments and no
/// amount: the leaves read both out of the signed bytes and `fold` merged their readings, so
/// neither is a number the caller hands in.
pub fn prove_invoice<let N: u32>(
    claims: [[Field; CLAIM_FIELDS]; N],
    proofs: [[Field; LEAF_PROOF_SIZE]; N],
    leaf_count: u32,
    keys: LeafKeys,
    dkim: [Field; DKIM_WITNESS_FIELDS],
    candidates: [Field; CANDIDATE_LIST_FIELDS],
    now: u64,
) -> InvoiceClaim {
    let (body, body_len) = reduce(claims, proofs, leaf_count, keys);

    let verified = verify_dkim(dkim, now);
    assert(body.body_digest == pack_digest(verified.body_hash), "body hash does not match bh=");
    // The leaves cover `[0, body_len)` and the final one padded its SHA with that same length, so
    // the digest above is over exactly the bytes they scanned. Nothing else pins the two together.
    assert(body_len != 0, "signed body is empty");

    // Opening the chain is what turns a commitment carried across the seams back into the set the
    // global features need. `replay` re-derives it under the same rule the leaves built it with,
    // and rejects a reordered or repeated offset.
    let records = unpack_candidates(candidates);
    assert(
        replay(CAND_CHAIN_SEED, records, body.cand_count) == body.cand_chain_out,
        "candidate list does not open the leaves' chain",
    );

    // `assert_root_shape` closed the cursor's near end; this is its far one.
    inflate::finalize(body.inflate_bit_out);

    let picked = score::pick(records, body.cand_count, body.max_minor);
    assert(picked.margin >= MIN_MARGIN, "payable total is ambiguous");

    InvoiceClaim {
        payee_domain_hash: verified.payee_domain_hash,
        amount: picked.amount,
        currency: picked.currency,
        reference: refscan::finalize(body.ref_state_out),
        nullifier: verified.nullifier,
        signer_key_hash: verified.signer_key_hash,
        // The leaves read it from the bytes and `fold` merged their readings; this refuses a body
        // that named no account under a label, or named two.
        iban_hash: invoice_destination::finalize(body.dest),
    }
}

fn unpack_candidates(flat: [Field; CANDIDATE_LIST_FIELDS]) -> [CandidateRecord; MAX_CANDIDATES] {
    let mut out: [CandidateRecord; MAX_CANDIDATES] = [invoice_claim::candidate::NO_CANDIDATE; MAX_CANDIDATES];
    for i in 0..MAX_CANDIDATES {
        let mut record: [Field; CAND_RECORD_FIELDS] = [0; CAND_RECORD_FIELDS];
        for j in 0..CAND_RECORD_FIELDS {
            record[j] = flat[i * CAND_RECORD_FIELDS + j];
        }
        out[i] = unpack_candidate(record);
    }
    out
}
