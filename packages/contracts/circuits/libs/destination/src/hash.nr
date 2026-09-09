//! The field layout invoice-scanner's `pay/fields.ts` already computes, restated as constraints.
//!
//! Every hash is Poseidon2 over a domain tag, a byte length, and the value packed little-endian 31
//! bytes to a field, with the field count fixed by the declared bound rather than by the value. The
//! fixed count is the point: a circuit's array width is a constant, so the service and the circuit
//! pack the same string into the same slots or they disagree in silence.

use crate::{IBAN_FIELDS, IBAN_MAX_LEN, UK_ACCOUNT_LEN, UK_SORT_LEN};
use poseidon::poseidon2::Poseidon2;

/// `packLeBytesIntoFields`: little-endian, 31 bytes to a field, `MAX` fixing the count.
pub fn pack_le<let MAX: u32>(bytes: [u8; MAX]) -> [Field; (MAX + 30) / 31] {
    let mut out: [Field; (MAX + 30) / 31] = [0; (MAX + 30) / 31];
    for i in 0..(MAX + 30) / 31 {
        let mut acc: Field = 0;
        let mut power: Field = 1;
        for j in 0..31 {
            let at = i * 31 + j;
            let inside = at < MAX;
            let byte = bytes[if inside { at } else { 0 }];
            acc += (if inside { byte } else { 0 }) as Field * power;
            power *= 256;
        }
        out[i] = acc;
    }
    out
}

/// An ASCII tag as one field, first input to every hash here. Two hashes over otherwise identical
/// fields differ because their tags do.
pub fn separator<let N: u32>(tag: [u8; N]) -> Field {
    assert(N <= 31, "a separator is one field");
    pack_le(tag)[0]
}

/// The account printed on the invoice, as the escrow's one field.
///
/// `bytes` is the electronic form — no spaces, upper case — zero-padded past `len`, which is what
/// the packing needs and what `scan` produces.
pub fn iban_hash(bytes: [u8; IBAN_MAX_LEN], len: u32) -> Field {
    let packed: [Field; IBAN_FIELDS] = pack_le(bytes);
    Poseidon2::hash([separator("eip/iban".as_bytes()), len as Field, packed[0], packed[1]], 4)
}

/// A UK domestic destination, from the two halves already packed.
///
/// The lengths are constants and carry no information, and they are hashed in regardless so that
/// one packing rule covers every string on this seam. `account` is `NNNNNNNN` and `sort` is
/// `NN-NN-NN`, each packed little-endian, which is the form `payout.ts` puts on the wire.
pub fn uk_account_hash(account: Field, sort: Field) -> Field {
    Poseidon2::hash(
        [
            separator("eip/uk".as_bytes()),
            UK_ACCOUNT_LEN as Field,
            account,
            UK_SORT_LEN as Field,
            sort,
        ],
        5,
    )
}
