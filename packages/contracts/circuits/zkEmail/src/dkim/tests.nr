//! Agreement with `packages/backend/invoice-scanner/src/mailcore/dkim.ts` on the whole corpus,
//! plus the pointer constraints that keep the witness honest.
//!
//! The witnesses come from `vectors.nr`, whose generator rebuilds each RSA preimage from the
//! delivered message and checks it against the one an independent signer produced. Bottom-up
//! header consumption and emptying `b=` on the signature being verified are therefore already
//! proven by the time a fixture exists; what follows is the circuit agreeing about it.

use crate::dkim::{DkimWitness, DOMAIN_MAX_LEN, domains_aligned, verify_dkim};
use crate::dkim::vectors;
use zkemail::Sequence;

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
