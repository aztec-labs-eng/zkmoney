//! The webhook Bridge signed, and reading a JSON value out of the bytes its signature covers.
//!
//! Bridge signs `"{timestamp}.{body}"` and delivers the signature on
//! `X-Webhook-Signature: t=…,v0=…`. The whole preimage is opaque here: the timestamp is not split
//! off and not read, because nothing this circuit proves depends on it. What the signature buys is
//! that every byte the scan below lands on is a byte Bridge put there.
//!
//! Locating a value is byte-exact on `"name":`, and the key has to be the ONLY one in the
//! preimage. Uniqueness is the whole nesting argument: an event carrying one deposit address has
//! that address bound, and an event carrying two is refused rather than half-read. Refused is the
//! safe direction and it is loud — a delivery this circuit cannot prove is a payment that does not
//! move, not a payment that moves to the wrong account.
//!
//! Whitespace between the colon and the value is skipped, so a pretty-printed body proves the same
//! statement as a compact one. Nothing else about JSON is modelled: a value that is not a plain
//! string, or one carrying an escape, is refused.

mod tests;

use crate::hash::sealed;
use crate::SIGNED_MAX_LEN;
use poseidon::poseidon2::Poseidon2;
use sha256::sha256_var;
use zkemail::{dkim::RSAPubkey, KEY_LIMBS_2048};

global QUOTE: u8 = 0x22;
global BACKSLASH: u8 = 0x5c;

/// Whitespace the scan will step over between a key's colon and its value.
global MAX_GAP: u32 = 8;

/// Everything the prover supplies about the delivery.
pub struct WebhookWitness {
    /// Exactly the bytes Bridge ran RSA over: `"{timestamp}.{body}"`. Re-serialising a parsed body
    /// changes what was signed.
    pub signed: BoundedVec<u8, SIGNED_MAX_LEN>,
    pub signature: [Field; KEY_LIMBS_2048],
    pub pubkey: RSAPubkey<KEY_LIMBS_2048>,
}

/// Signed bytes, sealed past their length, plus the public name of the key that signed them.
pub struct SignedEvent {
    /// Poseidon2 over the signer's modulus and Barrett parameter. The tier registry admits a key by
    /// this at ROLE_PAYOUT, so a rotated key is a separate admission. Same construction as the
    /// invoice circuit's `signer_key_hash`, deliberately: one way to name an RSA key in this repo.
    pub key_hash: Field,
    pub bytes: [u8; SIGNED_MAX_LEN],
    pub len: u32,
}

/// SHA-256 runs twice: Bridge digests the preimage and then signs that digest as if it were the
/// message, so what RSA covers is 32 bytes rather than the delivery.
pub fn verify_webhook(witness: WebhookWitness) -> SignedEvent {
    let digest = sha256_var(witness.signed.storage(), witness.signed.len() as u64);
    let signed_digest: BoundedVec<u8, 32> = BoundedVec::from_parts(digest, 32);
    let _ = witness.pubkey.verify_dkim_signature(signed_digest, witness.signature);
    SignedEvent {
        key_hash: Poseidon2::hash(witness.pubkey.hash(), 2),
        bytes: sealed(witness.signed),
        len: witness.signed.len(),
    }
}

/// Zero outside the signed region, so a scan that walks off the end reads nothing it can use.
fn byte_at(event: SignedEvent, i: u32) -> u8 {
    let inside = i < SIGNED_MAX_LEN;
    let byte = event.bytes[if inside { i } else { 0 }];
    if inside {
        byte
    } else {
        0
    }
}

/// How many times `token` occurs in the signed bytes, and where the first occurrence starts.
///
/// The window rolls: dropping the byte behind the cursor and taking the one ahead costs two field
/// multiplications a byte, against one per token byte for a fresh pack at every offset. Offset 0 is
/// an occurrence like any other — the window is primed before the loop rather than by its first
/// step, which is what keeps a token at the very start of the buffer visible.
pub fn count_token<let N: u32>(event: SignedEvent, token: [u8; N]) -> (u32, u32) {
    let mut needle: Field = 0;
    let mut window: Field = 0;
    let mut top: Field = 1;
    for j in 0..N {
        needle = needle * 256 + token[j] as Field;
        window = window * 256 + byte_at(event, j) as Field;
        if j != 0 {
            top = top * 256;
        }
    }

    let mut count = 0;
    let mut first = 0;
    // The cursor stays monotone, so equality carries it rather than a fresh range comparison at
    // every offset — the difference is most of what this scan costs.
    let mut inside = N <= event.len;

    for i in 0..SIGNED_MAX_LEN {
        if inside & (window == needle) {
            if count == 0 {
                first = i;
            }
            count += 1;
        }
        inside = inside & (i + N != event.len);
        window = (window - byte_at(event, i) as Field * top) * 256 + byte_at(event, i + N) as Field;
    }
    (count, first)
}

/// The string value that follows a key, given the offset just past that key's colon.
///
/// The closing quote is what ends it, so a value longer than `MAX` is refused rather than
/// truncated into a different value.
pub fn string_value<let MAX: u32>(event: SignedEvent, key_end: u32) -> BoundedVec<u8, MAX> {
    let mut open = 0;
    let mut opened = false;
    for i in 0..MAX_GAP {
        let byte = byte_at(event, key_end + i);
        if !opened {
            if byte == QUOTE {
                open = key_end + i;
                opened = true;
            } else {
                assert(is_json_space(byte), "value is not a JSON string");
            }
        }
    }
    assert(opened, "value is not a JSON string");

    let mut storage: [u8; MAX] = [0; MAX];
    let mut length = 0;
    let mut ended = false;
    for i in 0..MAX {
        let byte = byte_at(event, open + 1 + i);
        let closing = byte == QUOTE;
        if !ended & !closing {
            assert(byte != BACKSLASH, "value carries an escape");
            storage[i] = byte;
            length += 1;
        }
        ended = ended | closing;
    }
    // A value that exactly fills the bound is terminated by the byte just past it.
    assert(ended | (byte_at(event, open + 1 + MAX) == QUOTE), "value runs past its bound");
    assert(length != 0, "value is empty");

    BoundedVec::from_parts(storage, length)
}

pub fn lowercased<let MAX: u32>(v: BoundedVec<u8, MAX>) -> BoundedVec<u8, MAX> {
    let mut storage = v.storage();
    for i in 0..MAX {
        let byte = storage[i];
        storage[i] = if (byte >= 0x41) & (byte <= 0x5a) {
            byte + 32
        } else {
            byte
        };
    }
    BoundedVec::from_parts(storage, v.len())
}

/// The bytes RFC 8259 allows between tokens.
fn is_json_space(byte: u8) -> bool {
    (byte == 0x20) | (byte == 0x09) | (byte == 0x0a) | (byte == 0x0d)
}
