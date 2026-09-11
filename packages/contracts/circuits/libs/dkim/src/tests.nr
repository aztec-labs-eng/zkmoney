//! Agreement with `packages/backend/invoice-scanner/src/mailcore/dkim.ts` on the whole corpus,
//! plus the pointer constraints that keep the witness honest.
//!
//! The witnesses come from `vectors.nr`, whose generator rebuilds each RSA preimage from the
//! delivered message and checks it against the one an independent signer produced. Bottom-up
//! header consumption and emptying `b=` on the signature being verified are therefore already
//! proven by the time a fixture exists; what follows is the circuit agreeing about it.

use crate::{dkim_key_hash, DkimWitness, DOMAIN_MAX_LEN, domains_aligned, payee_field, verify_dkim};
use crate::vectors;
use zkemail::{dkim::RSAPubkey, Sequence};

fn passes(witness: DkimWitness, body_hash: [u8; 32]) {
    let verified = verify_dkim(witness, vectors::NOW);
    assert(verified.body_hash == body_hash, "body hash is not the signed bh=");
    assert(verified.payee_domain_hash != 0, "payee domain hash is unset");
    assert(verified.signer_key_hash != 0, "signer key hash is unset");
    assert(verified.nullifier != 0, "nullifier is unset");
}

fn domain<let N: u32>(text: str<N>) -> BoundedVec<u8, DOMAIN_MAX_LEN> {
    BoundedVec::from_array(text.as_bytes())
}

#[test]
fn relaxed_relaxed() {
    passes(
        vectors::relaxed_relaxed(),
        vectors::RELAXED_RELAXED_BODY_HASH,
    );
}

#[test]
fn relaxed_simple() {
    passes(vectors::relaxed_simple(), vectors::RELAXED_SIMPLE_BODY_HASH);
}

/// Two Received fields, `h=` names it once: the LAST one is signed.
#[test]
fn repeated_header_once_in_h() {
    passes(
        vectors::repeated_header_once_in_h(),
        vectors::REPEATED_HEADER_ONCE_IN_H_BODY_HASH,
    );
}

/// Reply-To named twice in `h=` with no instance in the message contributes nothing.
#[test]
fn absent_header_in_h() {
    passes(
        vectors::absent_header_in_h(),
        vectors::ABSENT_HEADER_IN_H_BODY_HASH,
    );
}

/// The first signature covers a different body, so the verified one is the second and its own
/// `b=` is the one emptied.
#[test]
fn two_signatures() {
    passes(vectors::two_signatures(), vectors::TWO_SIGNATURES_BODY_HASH);
}

#[test]
fn folded_header() {
    passes(vectors::folded_header(), vectors::FOLDED_HEADER_BODY_HASH);
}

#[test]
fn subdomain_alignment() {
    passes(
        vectors::subdomain_alignment(),
        vectors::SUBDOMAIN_ALIGNMENT_BODY_HASH,
    );
}

#[test]
fn invoice_nine_figures() {
    passes(
        vectors::invoice_nine_figures(),
        vectors::INVOICE_NINE_FIGURES_BODY_HASH,
    );
}

#[test(should_fail_with = "l= tag rejected")]
fn l_tag() {
    let _ = verify_dkim(vectors::l_tag(), vectors::NOW);
}

#[test(should_fail_with = "signature expired")]
fn expired_x() {
    let _ = verify_dkim(vectors::expired_x(), vectors::NOW);
}

/// The same `x=` is fine a second before it lapses.
#[test]
fn expiry_holds_until_it_lapses() {
    let witness = vectors::expired_x();
    let _ = verify_dkim(witness, witness.expiry - 1);
}

/// Naming an expiry the field does not carry buys the prover nothing.
#[test(should_fail_with = "expiry does not match the x= tag")]
fn expiry_must_be_the_x_tag() {
    let mut witness = vectors::expired_x();
    witness.expiry = 0;
    let _ = verify_dkim(witness, vectors::NOW);
}

/// One key, one From: every vector reports the same payee and signer.
#[test]
fn identity_is_stable_across_the_corpus() {
    let first = verify_dkim(vectors::relaxed_relaxed(), vectors::NOW);
    let second = verify_dkim(vectors::folded_header(), vectors::NOW);
    assert(first.payee_domain_hash == second.payee_domain_hash, "payee differs");
    assert(first.signer_key_hash == second.signer_key_hash, "signer differs");
    assert(first.nullifier != second.nullifier, "two messages share a nullifier");
}

/// `d=mail.telcom.example` and `d=telcom.example` are the same payee.
#[test]
fn subdomain_signing_reports_the_from_domain() {
    let plain = verify_dkim(vectors::relaxed_relaxed(), vectors::NOW);
    let sub = verify_dkim(vectors::subdomain_alignment(), vectors::NOW);
    assert(plain.payee_domain_hash == sub.payee_domain_hash, "payee is the signing domain");
}

#[test(should_fail)]
fn tampered_header_fails_rsa() {
    let mut witness = vectors::relaxed_relaxed();
    let mut storage = witness.header.storage();
    storage[90] = storage[90] + 1;
    witness.header = BoundedVec::from_parts(storage, witness.header.len());
    let _ = verify_dkim(witness, vectors::NOW);
}

#[test(should_fail_with = "DKIM-Signature must be the last signed field")]
fn dkim_field_must_end_the_preimage() {
    let mut witness = vectors::relaxed_relaxed();
    witness.dkim_field =
        Sequence { index: witness.dkim_field.index, length: witness.dkim_field.length - 1 };
    let _ = verify_dkim(witness, vectors::NOW);
}

#[test(should_fail_with = "sdid is not the d= value")]
fn sdid_must_be_the_d_tag() {
    let mut witness = vectors::relaxed_relaxed();
    witness.sdid = Sequence { index: witness.sdid.index + 1, length: witness.sdid.length - 1 };
    let _ = verify_dkim(witness, vectors::NOW);
}

#[test(should_fail_with = "sdid does not end at a tag boundary")]
fn sdid_must_reach_the_tag_boundary() {
    let mut witness = vectors::relaxed_relaxed();
    witness.sdid = Sequence { index: witness.sdid.index, length: witness.sdid.length - 1 };
    let _ = verify_dkim(witness, vectors::NOW);
}

#[test(should_fail_with = "From domain must follow '@'")]
fn from_domain_must_follow_the_at() {
    let mut witness = vectors::relaxed_relaxed();
    witness.from_domain =
        Sequence { index: witness.from_domain.index + 1, length: witness.from_domain.length - 1 };
    let _ = verify_dkim(witness, vectors::NOW);
}

#[test(should_fail_with = "From domain must end at")]
fn from_domain_must_reach_the_address_end() {
    let mut witness = vectors::relaxed_relaxed();
    witness.from_domain =
        Sequence { index: witness.from_domain.index, length: witness.from_domain.length - 1 };
    let _ = verify_dkim(witness, vectors::NOW);
}

#[test]
fn aligned_domains() {
    assert(domains_aligned(domain("telcom.example"), domain("telcom.example")));
    assert(domains_aligned(domain("mail.telcom.example"), domain("telcom.example")));
    assert(domains_aligned(domain("telcom.example"), domain("mail.telcom.example")));
    assert(domains_aligned(domain("a.b.c.telcom.example"), domain("telcom.example")));
}

/// The dot is load-bearing. Without it every one of these is a domain an ESP could register.
#[test]
fn unaligned_domains() {
    assert(!domains_aligned(domain("nottelcom.example"), domain("telcom.example")));
    assert(!domains_aligned(domain("telcom.example.evil.test"), domain("telcom.example")));
    assert(!domains_aligned(domain("telcom.example"), domain("telcom.exampl")));
    assert(!domains_aligned(domain("sendgrid.test"), domain("telcom.example")));
    assert(!domains_aligned(domain("telcom.exampleX"), domain("telcom.example")));
}

/// An empty domain aligns with nothing, including another empty one.
#[test]
fn empty_domains_never_align() {
    let empty: BoundedVec<u8, DOMAIN_MAX_LEN> = BoundedVec::new();
    assert(!domains_aligned(empty, domain("telcom.example")));
    assert(!domains_aligned(domain("telcom.example"), empty));
    assert(!domains_aligned(empty, empty));
}

/// Tag scans over a synthetic DKIM-Signature field.
///
/// The corpus fixtures are RSA-signed, so a repeated `x=` or `d=` cannot be built as one without
/// re-signing. These reach `scan_tags` directly and run the checks `verify_dkim` puts on its
/// result, which is where a repeat has to be caught.
mod tag_scan {
    use crate::HEADER_MAX_LEN;
    use crate::{scan_tags, Tags};
    use zkemail::{dkim::RSAPubkey, Sequence};

    /// The whole header is the DKIM-Signature field, which is where `verify_dkim` pins it anyway.
    fn tags_of<let N: u32>(text: str<N>) -> Tags {
        let header: BoundedVec<u8, HEADER_MAX_LEN> = BoundedVec::from_array(text.as_bytes());
        scan_tags(header, Sequence { index: 0, length: N })
    }

    // Restatements of `verify_dkim`'s own asserts, because a repeated tag cannot be built into an
    // RSA-signed fixture without re-signing. Keep them in step with the asserts they copy.
    fn check_l(t: Tags) {
        assert(t.l_count == 0, "l= tag rejected");
    }
    fn check_x(t: Tags) {
        assert(t.x_count * (t.x_count - 1) == 0, "x= tag repeats");
    }
    fn check_d(t: Tags) {
        assert(t.d_count == 1, "d= tag must appear exactly once");
    }

    #[test]
    fn single_tags_report_their_value_offsets() {
        let t = tags_of("dkim-signature:v=1; d=a.example; x=100; s=sel");
        check_l(t);
        check_x(t);
        check_d(t);
        assert(t.x_value == 35, "x= value offset");
        assert(t.d_value == 22, "d= value offset");
    }

    /// Case folding reaches the offsets, not just the counts.
    #[test]
    fn uppercase_tags_report_their_value_offsets() {
        let t = tags_of("dkim-signature:v=1; D=a.example; X=100; s=sel");
        check_x(t);
        check_d(t);
        assert(t.x_value == 35, "X= value offset");
        assert(t.d_value == 22, "D= value offset");
    }

    /// No `x=` reports the field end, which `parse_expiry` reads as no expiry.
    #[test]
    fn absent_x_reports_the_field_end() {
        let t = tags_of("dkim-signature:v=1; d=a.example; s=sel");
        check_x(t);
        assert(t.x_count == 0, "x= should be absent");
        assert(t.x_value == 38, "absent x= reports the field end");
    }

    #[test(should_fail_with = "x= tag repeats")]
    fn repeated_x_is_rejected() {
        check_x(tags_of("dkim-signature:v=1; d=a.example; x=100; x=200"));
    }

    #[test(should_fail_with = "d= tag must appear exactly once")]
    fn repeated_d_is_rejected() {
        check_d(tags_of("dkim-signature:v=1; d=a.example; d=b.example"));
    }

    #[test(should_fail_with = "d= tag must appear exactly once")]
    fn absent_d_is_rejected() {
        check_d(tags_of("dkim-signature:v=1; s=sel; x=100"));
    }

    #[test(should_fail_with = "l= tag rejected")]
    fn uppercase_l_is_rejected() {
        check_l(tags_of("dkim-signature:v=1; d=a.example; L=10"));
    }

    /// A folding CRLF still opens a tag, so `l=` cannot hide behind one.
    #[test(should_fail_with = "l= tag rejected")]
    fn l_after_a_fold_is_rejected() {
        check_l(tags_of("dkim-signature:v=1; d=a.example;\r\n l=10"));
    }
}

/// `payee_field` is the payment commitment's payee, pinned in
/// `backend/invoice-scanner/test/payCommitment.test.ts`: the escrow holds its note to this value.
#[test]
fn payee_field_is_the_commitment_payee() {
    assert_eq(
        payee_field(domain("nordwind.example")),
        0x29269dc3b68bd3509a4990c461065818195fd93d021980de0efee07afb30d8b0,
    );
}

/// What the signature binds is the From domain, under `payee_field`.
#[test]
fn the_payee_is_the_from_domain_under_payee_field() {
    let verified = verify_dkim(vectors::relaxed_relaxed(), vectors::NOW);
    assert_eq(verified.payee_domain_hash, payee_field(domain("telcom.example")));
}

/// One key signing for two domains is two registry entries: an entry admits a key for its `d=`.
#[test]
fn the_key_entry_is_bound_to_the_signing_domain() {
    let key = RSAPubkey { modulus: vectors::MODULUS, redc: vectors::REDC };
    let plain = verify_dkim(vectors::relaxed_relaxed(), vectors::NOW);
    let sub = verify_dkim(vectors::subdomain_alignment(), vectors::NOW);
    assert_eq(plain.signer_key_hash, dkim_key_hash(domain("telcom.example"), key));
    assert_eq(sub.signer_key_hash, dkim_key_hash(domain("mail.telcom.example"), key));
    assert(plain.signer_key_hash != sub.signer_key_hash, "one entry admits two signing domains");
    // `dkimKeyHash("telcom.example", modulus)` in `mail-extension/src/prove/tree/dkim.test.ts`.
    assert_eq(
        plain.signer_key_hash,
        0x1eb65afbed5b1cd86b069ebeed6f8e0a46ebea9ed642c412dad1c01cb2468633,
    );
}
