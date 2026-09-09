//! The field layout the service already computes, restated as constraints.
//!
//! Every hash here is Poseidon2 over a domain tag, a byte length, and the value packed
//! little-endian 31 bytes to a field with the field count fixed by the bound rather than by the
//! value. `pay/fields.ts` in invoice-scanner is the other half of that seam; the tests below pin
//! the two together on worked vectors, because a service and a circuit that pack the same string
//! into different slots disagree silently and the escrow reports it as a proof mismatch.

mod tests;

use crate::{ADDRESS_FIELDS, ADDRESS_MAX_LEN, INTENT_ID_FIELDS, INTENT_ID_MAX_LEN, REFERENCE_LEN};
use poseidon::poseidon2::Poseidon2;

/// BN254 split at 2^128, so a parsed hex string can be checked against the modulus in u128 halves.
global P_HI: u128 = 0x30644e72e131a029b85045b68181585d;
global P_LO: u128 = 0x2833e84879b9709143e1f593f0000001;
global TWO_128: Field = 0x100000000000000000000000000000000;

/// Bytes past `len` are the prover's to choose until they are zeroed, and every packing here runs
/// over the whole backing array.
pub fn sealed<let MAX: u32>(v: BoundedVec<u8, MAX>) -> [u8; MAX] {
    assert(v.len() <= MAX, "length runs past the bound");
    let mut storage = v.storage();
    let mut past = false;
    for i in 0..MAX {
        past = past | (i == v.len());
        if past {
            storage[i] = 0;
        }
    }
    storage
}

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

/// An ASCII tag as one field, first input to every hash here.
pub fn separator<let N: u32>(tag: [u8; N]) -> Field {
    assert(N <= 31, "a separator is one field");
    pack_le(tag)[0]
}

/// The reference the transfer was created with, and therefore the one Bridge signs back.
///
/// Binding the intent as well as the account is what stops a transfer created for one invoice from
/// standing in for another to the same supplier. `iban_hash` arrives as a field rather than as the
/// account bytes: the signed reference already determines it, so re-deriving it from the IBAN
/// would constrain nothing the commitment does not.
pub fn payout_commitment(intent_id: BoundedVec<u8, INTENT_ID_MAX_LEN>, iban_hash: Field) -> Field {
    let packed: [Field; INTENT_ID_FIELDS] = pack_le(sealed(intent_id));
    Poseidon2::hash(
        [
            separator("eip/payout".as_bytes()),
            intent_id.len() as Field,
            packed[0],
            packed[1],
            packed[2],
            iban_hash,
        ],
        6,
    )
}

/// The escrow's one-field handle on the address Bridge named. Lowercased, as the service hashes it.
pub fn deposit_address_hash(len: Field, packed: [Field; ADDRESS_FIELDS]) -> Field {
    Poseidon2::hash(
        [separator("eip/deposit".as_bytes()), len, packed[0], packed[1], packed[2]],
        5,
    )
}

pub fn pack_address(address: BoundedVec<u8, ADDRESS_MAX_LEN>) -> [Field; ADDRESS_FIELDS] {
    pack_le(sealed(address))
}

/// The field a `0x`-prefixed 32-byte lowercase hex string names — `toFieldHex` read backwards.
///
/// The canonicity check is what makes it a bijection. A 256-bit string names a residue, so
/// `commitment` and `commitment + p` would otherwise both open the same reference, and only one of
/// them is a string the service ever mints.
pub fn field_from_hex(text: BoundedVec<u8, REFERENCE_LEN>) -> Field {
    assert(text.len() == REFERENCE_LEN, "reference is not a 32-byte hex field");
    let bytes = text.storage();
    assert((bytes[0] == 0x30) & (bytes[1] == 0x78), "reference is not 0x-prefixed");

    let mut hi: u128 = 0;
    let mut lo: u128 = 0;
    for i in 0..32 {
        hi = hi * 16 + nibble(bytes[2 + i]) as u128;
        lo = lo * 16 + nibble(bytes[34 + i]) as u128;
    }

    assert((hi < P_HI) | ((hi == P_HI) & (lo < P_LO)), "reference is not a field element");
    hi as Field * TWO_128 + lo as Field
}

fn nibble(byte: u8) -> u8 {
    let digit = (byte >= 0x30) & (byte <= 0x39);
    let lower = (byte >= 0x61) & (byte <= 0x66);
    assert(digit | lower, "reference holds a byte no lowercase hex digit may hold");
    // Selected before the subtraction, so a rejected byte fails the assertion above and not an
    // unsigned underflow further down.
    byte - (if digit { 0x30 } else if lower { 0x57 } else { 0 })
}
