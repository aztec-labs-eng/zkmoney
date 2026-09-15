//! What a DKIM-signed invoice claims, decided from its leaves.
//!
//! This is the verdict over a body already folded: the RSA signature checked, the finished digest
//! held against `bh=`, the two open ends of the fold chain closed, and the candidate set scored. The
//! leaves themselves are verified and folded by `PaylinkEmail::fold_invoice_leaves`, which is the
//! only reason an invoice of any length is reachable — see `invoice_claim::reduce`.
//!
//! It runs inside `PaylinkEmail::deposit_with_invoice` as a MEGA circuit, which is also what makes
//! verifying a leaf affordable at all: the same verification opcode costs 681,881 gates as Ultra and
//! about a twentieth of that as Mega.
//!
//! # What is real, and what is not
//!
//! The signature, the body hash, the chain, the score and the payout account all run: a witness
//! built by `@obsidion/mail-extension` executes through this function and returns a claim.
//! `refscan::finalize` and `inflate::finalize` are the two that do not — both are leaf-side
//! placeholders, and each refuses any state a real scan would have moved, so neither can be read as
//! a result.

pub mod dkim_seam;
pub mod hint;
pub mod score;
pub mod attachment;
pub mod pdf;
pub mod pdf_hint;

use dkim_seam::{DKIM_WITNESS_FIELDS, verify_dkim};
use invoice_claim::{
    assert_root_shape,
    candidate::{
        CAND_CHAIN_SEED, CAND_RECORD_FIELDS, CandidateRecord, replay, unpack as unpack_candidate,
    },
    inflate,
    MAX_CANDIDATES,
    pack_digest,
    RangeClaim,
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

/// Decide what a DKIM-signed invoice claims, from the claim its leaves folded to.
///
/// `body` is the whole-body range `PaylinkEmail::fold_invoice_leaves` returned. Its two open ends
/// are closed here rather than in the fold, because only this layer knows the chain has finished:
/// a fold call cannot tell a partial claim from a whole one.
///
/// `now` is the instant the signature's expiry is checked against — the escrow bounds it against
/// the L2 head, because this circuit cannot.
///
/// `candidates` is the flat list the leaves' chain opens to; slots past `body.cand_count` are
/// ignored by `replay`. There is no payout destination among the arguments and no amount: the leaves
/// read both out of the signed bytes and `fold` merged their readings, so neither is a number the
/// caller hands in.
pub fn finalize(
    body: RangeClaim,
    dkim: [Field; DKIM_WITNESS_FIELDS],
    candidates: [Field; CANDIDATE_LIST_FIELDS],
    now: u64,
) -> InvoiceClaim {
    // The near end of every chain the leaves carry, and the far end that says they reached the
    // body's last byte. Until this runs, a fold chain is only internally consistent.
    let body_len = assert_root_shape(body);

    let verified = verify_dkim(dkim, now);
    assert(body.body_digest == pack_digest(verified.body_hash), "body hash does not match bh=");
    // The leaves cover `[0, body_len)` and the final one padded its SHA with that same length, so
    // the digest above is over exactly the bytes they scanned. Nothing else pins the two together.
    assert(body_len != 0, "signed body is empty");
    // The signed text prints the From domain after an '@', so the document names its own sender
    // and a body signed by a relay over someone else's invoice has no witness.
    assert(
        body.sender_commit == verified.payee_domain_hash,
        "signed body does not name the From domain",
    );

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
        currency: score::settle_currency(picked.currency, body.currency_mask),
        reference: refscan::finalize(body.ref_state_out),
        nullifier: verified.nullifier,
        signer_key_hash: verified.signer_key_hash,
        // The leaves read it from the bytes and `fold` merged their readings; this refuses a body
        // that named no account under a label, or named two.
        iban_hash: invoice_destination::finalize(body.dest),
    }
}

/// `finalize`, for an invoice whose figures and account are drawn inside an attached PDF.
///
/// The body's own chain closes exactly as before, with one difference of shape: its text carries no
/// figure, and one of its ranges published the decoded window the attachment's stream sits at. The
/// page lane's findings stand where the leaves' would, after `attachment::join_attachment` has held
/// the three lanes to that window and to one another. `candidates` opens the PAGES' chain.
pub fn finalize_attached(
    body: RangeClaim,
    dkim: [Field; DKIM_WITNESS_FIELDS],
    candidates: [Field; CANDIDATE_LIST_FIELDS],
    now: u64,
    attachment: attachment::Attachment,
) -> InvoiceClaim {
    let body_len = invoice_claim::assert_root_shape_attached(body);

    let verified = verify_dkim(dkim, now);
    assert(body.body_digest == pack_digest(verified.body_hash), "body hash does not match bh=");
    assert(body_len != 0, "signed body is empty");

    let pages = attachment::join_attachment(
        attachment,
        body.decoded_commit,
        body.decoded_offset,
        body.decoded_len,
        CAND_CHAIN_SEED,
    );

    finalize_pages(body, verified, candidates, pages)
}

pub fn finalize_pdf(
    body: invoice_claim::bound::BoundBodyClaim,
    dkim: [Field; DKIM_WITNESS_FIELDS],
    candidates: [Field; CANDIDATE_LIST_FIELDS],
    now: u64,
    attachment: pdf::PdfAttachment,
) -> InvoiceClaim {
    let (_, file_commit, file_len) = invoice_claim::bound::assert_root(body);
    let verified = verify_dkim(dkim, now);
    dkim_seam::assert_pdf_mime(dkim, body.mime_boundary_commit);
    assert(body.range.body_digest == pack_digest(verified.body_hash), "body hash does not match bh=");
    let pages = pdf::join(attachment, file_commit, file_len);
    let records = unpack_candidates(candidates);
    pdf::replay_candidates(attachment, records);
    let mut invoice = finalize_page_records(body.range, verified, records, pages);
    // Profile 3 treats every non-PDF MIME part as transport only. No cover reference can become
    // an economic field; a future PDF reference lane must authenticate its own page evidence.
    invoice.reference = 0;
    invoice
}

fn finalize_pages(
    body: RangeClaim,
    verified: dkim_seam::VerifiedDkim,
    candidates: [Field; CANDIDATE_LIST_FIELDS],
    pages: attachment::PagesClaim,
) -> InvoiceClaim {
    let records = unpack_candidates(candidates);
    assert(
        replay(CAND_CHAIN_SEED, records, pages.cand_count) == pages.cand_chain_out,
        "candidate list does not open the pages' chain",
    );
    finalize_page_records(body, verified, records, pages)
}

fn finalize_page_records(
    body: RangeClaim,
    verified: dkim_seam::VerifiedDkim,
    records: [CandidateRecord; MAX_CANDIDATES],
    pages: attachment::PagesClaim,
) -> InvoiceClaim {
    assert(pages.cand_count != 0, "attachment carries no currency figure");
    // The From domain is printed after an '@' in the signed text or on a page of the PDF.
    let payee = verified.payee_domain_hash;
    assert(
        (body.sender_commit == payee) | (pages.sender_commit == payee),
        "neither the signed body nor the PDF names the From domain",
    );

    inflate::finalize(body.inflate_bit_out);

    let picked = score::pick(records, pages.cand_count, pages.max_minor);
    assert(picked.margin >= MIN_MARGIN, "payable total is ambiguous");

    InvoiceClaim {
        payee_domain_hash: verified.payee_domain_hash,
        amount: picked.amount,
        currency: score::settle_currency(picked.currency, pages.currency_mask),
        // The reference is read in the clear for a PDF invoice; the body's scanner saw base64.
        reference: refscan::finalize(body.ref_state_out),
        nullifier: verified.nullifier,
        signer_key_hash: verified.signer_key_hash,
        iban_hash: invoice_destination::finalize(pages.dest),
    }
}

/// The escrow note's lock is the invoice's own From domain, as `invoice_dkim::payee_field` hashes
/// it and the payment commitment carries it, so only a claim proving that domain opens the escrow.
pub fn assert_locked_to_payee(note_lock: Field, invoice: InvoiceClaim) {
    assert(note_lock == invoice.payee_domain_hash, "note lock is not the invoice's From domain");
}

fn unpack_candidates(flat: [Field; CANDIDATE_LIST_FIELDS]) -> [CandidateRecord; MAX_CANDIDATES] {
    let mut out: [CandidateRecord; MAX_CANDIDATES] =
        [invoice_claim::candidate::NO_CANDIDATE; MAX_CANDIDATES];
    for i in 0..MAX_CANDIDATES {
        let mut record: [Field; CAND_RECORD_FIELDS] = [0; CAND_RECORD_FIELDS];
        for j in 0..CAND_RECORD_FIELDS {
            record[j] = flat[i * CAND_RECORD_FIELDS + j];
        }
        out[i] = unpack_candidate(record);
    }
    out
}

mod lock_tests {
    use super::{assert_locked_to_payee, InvoiceClaim};

    fn claim(payee: Field) -> InvoiceClaim {
        InvoiceClaim {
            payee_domain_hash: payee,
            amount: 120000,
            currency: 0x474250,
            reference: 0,
            nullifier: 1,
            signer_key_hash: 2,
            iban_hash: 3,
        }
    }

    #[test]
    fn a_note_locked_to_the_from_domain_passes() {
        assert_locked_to_payee(7, claim(7));
    }

    #[test(should_fail_with = "note lock is not the invoice's From domain")]
    fn a_note_locked_elsewhere_is_refused() {
        assert_locked_to_payee(8, claim(7));
    }
}
