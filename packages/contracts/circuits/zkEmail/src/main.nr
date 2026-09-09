mod dkim;
mod body;
mod classify;
/// Reference vectors the circuit replays. Tests only; nothing in main reaches it.
mod vectors;

use body::BodyWitness;
use classify::ClassifyWitness;
use dkim::DkimWitness;

/// Largest canonicalised body the scan covers. The median real invoice body is ~85 KiB; this is
/// deliberately smaller so the skeleton compiles quickly, and the body lane raises it once the
/// scan is real.
pub global BODY_MAX_LEN: u32 = 8192;

/// Largest canonicalised signed header block.
pub global HEADER_MAX_LEN: u32 = 1024;

/// Ceiling on currency figures in one body. A body carrying more has no witness, and says so by
/// name. Feature extraction is quadratic in this; `classify::MAX_PROBES` has to stay clear of
/// twice it, because the trailing-code form probes about two offsets per figure.
pub global MAX_CANDIDATES: u32 = 32;

/// Smallest score gap, in classifier fixed point, between the winner and the best DIFFERENT
/// amount. Below this the body is too ambiguous to pay from.
pub global MIN_MARGIN: i32 = 100;

/// Longest IBAN `iban_hash` covers. Fixes the packed field count, so widening it moves every hash
/// under it on both sides of the seam.
pub global IBAN_MAX_LEN: u32 = 34;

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
    /// Poseidon2 over the IBAN printed on the invoice, as
    /// [H("eip/iban"), byte length, the UTF-8 bytes packed little-endian 31 to a field and
    /// zero-padded to IBAN_MAX_LEN]. The payout proof exposes the same value over the account its
    /// provider signed for, and the escrow requires the two to agree — that is what makes paying a
    /// deposit address the same act as paying this account. Byte-for-byte the `ibanHash` in
    /// invoice-scanner's `pay/payoutAttestation.ts`.
    pub iban_hash: Field,
}

/// Prove that the named sender DKIM-signed this invoice and that `amount` is its payable total.
///
/// Three obligations, one per module:
///   `dkim`     the signature verifies under the supplied key, the signing domain is
///              organizationally aligned with the From domain, and the signature has not expired
///              at `now`;
///   `body`     the scanned bytes are the ones the signature's `bh=` covers;
///   `classify` `amount` is the highest-scoring currency figure in those bytes, over a candidate
///              set proven to hold every currency figure they contain.
///
/// `now` is the only supplied public input. `iban_hash` is supplied privately and is NOT yet
/// derived from the signed bytes — see `assert_iban_hash_bound`.
fn main(
    now: pub u64,
    dkim_witness: DkimWitness,
    body_witness: BodyWitness,
    classify_witness: ClassifyWitness,
    iban_hash: Field,
) -> pub InvoiceClaim {
    let verified = dkim::verify_dkim(dkim_witness, now);
    let scanned = body::verify_body(body_witness, verified.body_hash);
    let picked = classify::classify(scanned, classify_witness);

    assert(picked.margin >= MIN_MARGIN, "payable total is ambiguous");
    assert_iban_hash_bound(iban_hash);

    InvoiceClaim {
        payee_domain_hash: verified.payee_domain_hash,
        amount: picked.amount,
        currency: picked.currency,
        reference: picked.reference,
        nullifier: verified.nullifier,
        signer_key_hash: verified.signer_key_hash,
        iban_hash,
    }
}

/// Placeholder binding for `iban_hash`, and the marker for the gap it stands in.
///
/// The hash is a prover-chosen witness, so all this holds is that one was supplied — nothing ties
/// it to the bytes the signature covers, and the escrow's payout check is therefore no stronger
/// than the prover until it does. The body lane replaces this whole function with an extraction of
/// the IBAN from the scanned body under its printed label, hashed to the layout `InvoiceClaim`
/// documents.
fn assert_iban_hash_bound(iban_hash: Field) {
    assert(iban_hash != 0, "iban_hash is not bound to the signed body");
}

/// Sentinel a stub compares witness data against, so the assertion fails at execution and the
/// optimiser cannot fold it away at compile time. Every stub is passed a value from its own
/// witness; the lane deletes the assertion along with the placeholder body.
pub global STUB_SENTINEL: Field = 0x53545542; // "STUB"

/// The `iban_hash` layout, pinned against the service that already computes it.
///
/// `ibanHash` in invoice-scanner's `pay/payoutAttestation.ts` is poseidon2 over the "eip/iban" tag
/// then `packStringBound`: the byte length, then the UTF-8 bytes little-endian 31 to a field,
/// zero-padded to a count fixed by IBAN_MAX_LEN rather than by the value. Two sides packing the
/// same string into different slots produce two numbers the escrow reports as a proof mismatch, so
/// the extraction lane builds against this vector rather than rediscovering it.
#[test]
fn test_iban_hash_layout_matches_the_service() {
    // The bound, not the value, fixes the field count.
    assert_eq((IBAN_MAX_LEN + 30) / 31, 2);

    let separator = 0x6e6162692f706965; // "eip/iban", packed the same way, as one field
    // "GB33BUKB20201555555555"
    let length = 22;
    let packed = [0x3535353535353535353130323032424b554233334247, 0];

    assert_eq(
        poseidon::poseidon2::Poseidon2::hash([separator, length, packed[0], packed[1]], 4),
        0x0cdb71961b3d82f7c9f928bbdb583c3da1a655c86cf7d6441dbea4d6ca7ff70d,
    );
}
