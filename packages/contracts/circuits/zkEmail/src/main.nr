mod body;
mod part;
mod decode;
mod classify;
/// Reference vectors the circuit replays. Tests only; nothing in main reaches it.
mod vectors;

use body::BodyWitness;
use classify::ClassifyWitness;
use invoice_destination::scan::DEST_MAX_PROBES;
use invoice_dkim::{DkimWitness, verify_dkim};

/// Largest canonicalised body the signature covers.
///
/// Whole-body work is the SHA-256 that reproduces `bh=`, at 68 gates a byte, so this is the bound
/// a bigger message moves and the one to raise for a median real invoice, which runs ~85 KiB.
pub global SIGNED_MAX_LEN: u32 = 8192;

/// Largest decoded text the classifier scans.
///
/// This is one text part of the body, not the body: `part` scopes the window and `decode` turns it
/// into one byte per character. The classifier's per-byte work is an order of magnitude over the
/// body hash's, so it is this bound and not `SIGNED_MAX_LEN` that a proof's size turns on.
pub global BODY_MAX_LEN: u32 = 8192;

/// Largest canonicalised signed header block. Owned by `invoice_dkim`, which sizes the witness.
pub use invoice_dkim::HEADER_MAX_LEN;

/// Ceiling on currency figures in one body. A body carrying more has no witness, and says so by
/// name. Feature extraction is quadratic in this; `classify::MAX_PROBES` has to stay clear of
/// twice it, because the trailing-code form probes about two offsets per figure.
pub global MAX_CANDIDATES: u32 = 32;

/// Smallest score gap, in classifier fixed point, between the winner and the best DIFFERENT
/// amount. Below this the body is too ambiguous to pay from.
pub global MIN_MARGIN: i32 = 100;

/// What the proof asserts about one DKIM-signed invoice.
///
/// Flattened into the proof's public inputs in declaration order, so the on-chain verifier reads
/// them positionally: [payee_domain_hash, amount, currency, reference, nullifier, signer_key_hash,
/// iban_hash]. New fields append, so an index a consumer already reads never moves.
pub struct InvoiceClaim {
    /// Poseidon2 over the packed From domain. The payee, not the signing platform.
    pub payee_domain_hash: Field,
    /// Payable total in minor units.
    pub amount: Field,
    /// ISO-4217 code packed big-endian, e.g. "GBP" as 0x474250.
    pub currency: Field,
    /// Poseidon2 over the packed invoice reference; zero when the body carries none.
    pub reference: Field,
    /// Poseidon2 over the DKIM signature limbs. One message, one nullifier.
    pub nullifier: Field,
    /// Poseidon2 over the signer's RSA modulus and Barrett parameter.
    pub signer_key_hash: Field,
    /// The account the invoice printed, read from the signed bytes under its own label by
    /// `invoice_destination`. The payout proof exposes the same value over the account its provider
    /// signed for, and the escrow requires the two to agree — that is what makes paying a deposit
    /// address the same act as paying this account.
    pub iban_hash: Field,
}

/// Prove that the named sender DKIM-signed this invoice and that `amount` is its payable total.
///
/// One obligation per module:
///   `invoice_dkim` the signature verifies under the supplied key, the signing domain is
///                  organizationally aligned with the From domain, and the signature has not
///                  expired at `now`;
///   `body`         the scanned bytes are the ones the signature's `bh=` covers;
///   `part`         the window is one text part of those bytes, cut at delimiters carrying the
///                  boundary the signed Content-Type declares;
///   `decode`       that part read under the transfer and character tables its own headers name;
///   `classify`     `amount` is the highest-scoring currency figure in those bytes, over a
///                  candidate set proven to hold every currency figure they contain.
///
/// One more, `invoice_destination`, reads the payout account out of the same decoded text under its
/// printed label, and refuses text that names more than one. It reads what `classify` reads, so the
/// total and the account it is paid to come off one page. `now` is the only supplied public input.
fn main(
    now: pub u64,
    dkim_witness: DkimWitness,
    body_witness: BodyWitness,
    classify_witness: ClassifyWitness,
) -> pub InvoiceClaim {
    let verified = verify_dkim(dkim_witness, now);
    let scanned = body::verify_body(body_witness, verified.body_hash);
    let text = decode::decode(part::text_part(dkim_witness.header, scanned));
    let picked = classify::classify(text, classify_witness);

    assert(picked.margin >= MIN_MARGIN, "payable total is ambiguous");
    let destination = invoice_destination::scan::scan::<BODY_MAX_LEN, 0, BODY_MAX_LEN, DEST_MAX_PROBES>(
        text.storage(),
    );

    InvoiceClaim {
        payee_domain_hash: verified.payee_domain_hash,
        amount: picked.amount,
        currency: picked.currency,
        reference: picked.reference,
        nullifier: verified.nullifier,
        signer_key_hash: verified.signer_key_hash,
        iban_hash: invoice_destination::finalize(destination),
    }
}

/// Sentinel a stub compares witness data against, so the assertion fails at execution and the
/// optimiser cannot fold it away at compile time. Every stub is passed a value from its own
/// witness; the lane deletes the assertion along with the placeholder body.
pub global STUB_SENTINEL: Field = 0x53545542; // "STUB"
