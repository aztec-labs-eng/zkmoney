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
//! One level of nesting is read the same way. A unique key may introduce a flat object, `{` to the
//! first `}` with no `{` between, and a member is the first occurrence of its key inside that
//! span. The span is what makes the member's key allowed to repeat elsewhere: `"amount":` occurs
//! at the top of a transfer event and again under `"destination"`, and only the second is the
//! payee's.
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
global OPEN_BRACE: u8 = 0x7b;
global CLOSE_BRACE: u8 = 0x7d;

/// Whitespace the scan will step over between a key's colon and its value.
global MAX_GAP: u32 = 8;

/// "bridge/key", packed little-endian: the separator a Bridge signing key is named under.
global BRIDGE_KEY_SEPARATOR: Field = 0x79656b2f656764697262;

/// Widest flat object a member is read out of, `{` to `}`. A real `destination` runs about 200
/// bytes with every rail's identifiers; past this bound the object is refused, not truncated.
pub global OBJECT_MAX_LEN: u32 = 512;

/// Everything the prover supplies about the delivery.
pub struct WebhookWitness {
    /// Exactly the bytes Bridge ran RSA over: `"{timestamp}.{body}"`. Re-serialising a parsed body
    /// changes what was signed.
    pub signed: BoundedVec<u8, SIGNED_MAX_LEN>,
    pub signature: [Field; KEY_LIMBS_2048],
    pub pubkey: RSAPubkey<KEY_LIMBS_2048>,
}

/// Zero bytes past the bound, so a scan reads the byte ahead of its window without a guard at the
/// last offset. No token is longer than this.
pub global SCAN_PAD: u32 = 32;

/// Signed bytes, sealed past their length, plus the public name of the key that signed them.
pub struct SignedEvent {
    /// `bridge_key_hash` of the signer. The tier registry admits a key by this at ROLE_PAYOUT, and
    /// an invoice escrow's terms commit to it, so a rotated key is a separate admission and a
    /// separate escrow address.
    pub key_hash: Field,
    pub bytes: [u8; SIGNED_MAX_LEN + SCAN_PAD],
    pub len: u32,
}

/// The sealed bytes with `SCAN_PAD` zeros after them.
pub fn padded(sealed: [u8; SIGNED_MAX_LEN]) -> [u8; SIGNED_MAX_LEN + SCAN_PAD] {
    let mut out: [u8; SIGNED_MAX_LEN + SCAN_PAD] = [0; SIGNED_MAX_LEN + SCAN_PAD];
    for i in 0..SIGNED_MAX_LEN {
        out[i] = sealed[i];
    }
    out
}

/// SHA-256 runs twice: Bridge digests the preimage and then signs that digest as if it were the
/// message, so what RSA covers is 32 bytes rather than the delivery.
pub fn verify_webhook(witness: WebhookWitness) -> SignedEvent {
    let digest = sha256_var(witness.signed.storage(), witness.signed.len() as u64);
    let signed_digest: BoundedVec<u8, 32> = BoundedVec::from_parts(digest, 32);
    let _ = witness.pubkey.verify_dkim_signature(signed_digest, witness.signature);
    SignedEvent {
        key_hash: bridge_key_hash(witness.pubkey),
        bytes: padded(sealed(witness.signed)),
        len: witness.signed.len(),
    }
}

/// The public name of the key that signed: Poseidon2 over a separator and the key's own limbs.
///
/// The same construction as `invoice_dkim::dkim_key_hash` without the signing domain a webhook has
/// none of, and deliberately not zkemail's `RSAPubkey::hash`, which folds the limbs through
/// Poseidon-1. A key has to be namable from its published bytes on BOTH sides: an invoice escrow's
/// terms commit to this value, and the payer computes it from the key it holds rather than reading
/// it back out of the proof it is about to accept.
pub fn bridge_key_hash(key: RSAPubkey<KEY_LIMBS_2048>) -> Field {
    // Was zkemail's `hash()`, which range-checked the limbs before folding them. Packing is only
    // injective over limbs that fit, so the check stays.
    key.validate_in_range();
    let mut inputs: [Field; 1 + 2 * KEY_LIMBS_2048] = [0; 1 + 2 * KEY_LIMBS_2048];
    inputs[0] = BRIDGE_KEY_SEPARATOR;
    for i in 0..KEY_LIMBS_2048 {
        inputs[1 + i] = key.modulus[i];
        inputs[1 + KEY_LIMBS_2048 + i] = key.redc[i];
    }
    Poseidon2::hash(inputs, 1 + 2 * KEY_LIMBS_2048)
}

/// Zero outside the signed region, so a scan that walks off the end reads nothing it can use.
fn byte_at(event: SignedEvent, i: u32) -> u8 {
    let inside = i < SIGNED_MAX_LEN + SCAN_PAD;
    let byte = event.bytes[if inside { i } else { 0 }];
    if inside {
        byte
    } else {
        0
    }
}

/// `byte_at` for an index the caller has bounded by `SIGNED_MAX_LEN + SCAN_PAD`, so no guard.
fn scan_at(event: SignedEvent, i: u32) -> u8 {
    event.bytes[i]
}

/// One token's rolling window over the signed bytes, with what it has counted so far.
///
/// The window rolls: dropping the byte behind the cursor and taking the one ahead costs two field
/// multiplications a byte, against one per token byte for a fresh pack at every offset. Offset 0 is
/// an occurrence like any other — the window is primed before the walk rather than by its first
/// step, which is what keeps a token at the very start of the buffer visible.
///
/// Field accumulators, because a u32 counter would range-check every predicated increment, and a
/// cursor that stays monotone lets equality carry `inside` rather than a fresh range comparison at
/// every offset. Either would cost more than the window itself.
struct Cursor<let N: u32> {
    needle: Field,
    top: Field,
    window: Field,
    count: Field,
    first: Field,
    inside: bool,
}

impl<let N: u32> Cursor<N> {
    fn prime(event: SignedEvent, token: [u8; N]) -> Self {
        std::static_assert(N <= SCAN_PAD, "the window runs past the padding");
        let mut needle: Field = 0;
        let mut window: Field = 0;
        let mut top: Field = 1;
        for j in 0..N {
            needle = needle * 256 + token[j] as Field;
            window = window * 256 + scan_at(event, j) as Field;
            if j != 0 {
                top = top * 256;
            }
        }
        Cursor { needle, top, window, count: 0, first: 0, inside: N <= event.len }
    }

    /// Count the window at `i`, then roll it one byte on.
    fn step(&mut self, event: SignedEvent, i: u32) {
        let hit = self.inside & (self.window == self.needle);
        if hit & (self.count == 0) {
            self.first = i as Field;
        }
        self.count += hit as Field;
        self.inside = self.inside & (i + N != event.len);
        self.window = (self.window - scan_at(event, i) as Field * self.top) * 256
            + scan_at(event, i + N) as Field;
    }

    fn found(self) -> (u32, u32) {
        (self.count as u32, self.first as u32)
    }
}

/// How many times `token` occurs in the signed bytes, and where the first occurrence starts.
pub fn count_token<let N: u32>(event: SignedEvent, token: [u8; N]) -> (u32, u32) {
    let mut cursor = Cursor::prime(event, token);
    for i in 0..SIGNED_MAX_LEN {
        cursor.step(event, i);
    }
    cursor.found()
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

/// A flat object, copied out of the signed bytes once so the member scans index it at constant
/// offsets: `span[i]` is the byte at `open + 1 + i`, zero past the signed end. A read at a witness
/// offset is a memory op and a guard; the copy pays for each byte once, and the scans over it pay
/// for none.
pub struct FlatObject {
    pub open: u32,
    /// Index into `span` of the first `}`.
    pub close: u32,
    pub span: [u8; OBJECT_SPAN],
}

/// `OBJECT_MAX_LEN` plus room for a token that starts at the bound.
global OBJECT_SPAN: u32 = OBJECT_MAX_LEN + 16;

/// The flat object that follows a key, given the offset just past that key's colon.
///
/// A `{` inside the span is refused: a nested object would make "first key after the brace" read
/// a member of the wrong object. A `}` inside a string value closes the span early, which can only
/// lose a member, never take one from outside.
pub fn flat_object(event: SignedEvent, key_end: u32) -> FlatObject {
    let mut open = 0;
    let mut opened = false;
    for i in 0..MAX_GAP {
        let byte = byte_at(event, key_end + i);
        if !opened {
            if byte == OPEN_BRACE {
                open = key_end + i;
                opened = true;
            } else {
                assert(is_json_space(byte), "value is not a JSON object");
            }
        }
    }
    assert(opened, "value is not a JSON object");

    let mut span: [u8; OBJECT_SPAN] = [0; OBJECT_SPAN];
    for i in 0..OBJECT_SPAN {
        span[i] = byte_at(event, open + 1 + i);
    }

    let mut close = 0;
    let mut closed = false;
    for i in 0..OBJECT_MAX_LEN {
        let byte = span[i];
        if !closed {
            assert(byte != OPEN_BRACE, "object holds a nested object");
            if byte == CLOSE_BRACE {
                close = i;
                closed = true;
            }
        }
    }
    assert(closed, "object runs past its bound");
    FlatObject { open, close, span }
}

/// Where `token` first occurs inside the object, as an offset into the signed bytes, and whether
/// it occurs at all.
///
/// Same rolling window as `count_token`, over the span alone. The first occurrence is the member:
/// a JSON object names each key once, and a body that repeats one is Bridge's to answer for, not a
/// choice this makes.
pub fn member<let N: u32>(object: FlatObject, token: [u8; N]) -> (bool, u32) {
    let mut needle: Field = 0;
    let mut window: Field = 0;
    let mut top: Field = 1;
    for j in 0..N {
        needle = needle * 256 + token[j] as Field;
        window = window * 256 + object.span[j] as Field;
        if j != 0 {
            top = top * 256;
        }
    }

    let mut found = false;
    let mut at = 0;
    let mut inside = N <= object.close;
    for i in 0..OBJECT_MAX_LEN {
        if inside & !found & (window == needle) {
            at = i;
            found = true;
        }
        inside = inside & (i + N != object.close);
        window = (window - object.span[i] as Field * top) * 256 + object.span[i + N] as Field;
    }
    (found, object.open + 1 + at)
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
