//! A signed-body range and the exact base64 payload bytes it owns. Unlike the legacy decoded
//! window, this statement carries every decoded byte from FILE_SEED to the objects file commitment.
//! The payload interval is shared by every leaf; each leaf decodes its intersection with that
//! interval, including bytes in swept prefix and final chunks. No halo byte is decoded twice.

use super::{RangeClaim, CLAIM_FIELDS, KIND_BASE64, KIND_FINAL, serialize, deserialize, fold};
use super::recursion::{commit, VKEY_SIZE, LEAF_PROOF_SIZE, HONK_IDENTIFIER};
use invoice_commit::{Carry, FILE_SEED, NO_CARRY, file_flush};
use std::verify_proof_with_type;

/// Base64 phase and the preceding sextet. Padding is 0 while decoding, 1 after the first of two
/// padding characters, and 2 once padding closed the payload. CR/LF never advances this state.
#[derive(Eq)]
pub struct DecodeState {
    pub phase: u8,
    pub sextet: u8,
    pub padding: u8,
}

pub global DECODE_START: DecodeState = DecodeState { phase: 0, sextet: 0, padding: 0 };
pub global BOUND_KEY_COUNT: u32 = 4;
pub global BOUND_FIELDS: u32 = CLAIM_FIELDS + 24;
/// Version3 body claims authenticate MIME transport only; economic evidence is the selected PDF.
pub global BOUND_TRANSPORT_PROFILE: u32 = 3;

pub struct BoundBodyClaim {
    pub range: RangeClaim,
    pub payload_start: u32,
    pub payload_end: u32,
    pub mime_boundary_commit: Field,
    pub decode_in: DecodeState,
    pub decode_out: DecodeState,
    pub state_in: Field,
    pub carry_in: Carry,
    pub count_in: u32,
    pub state_out: Field,
    pub carry_out: Carry,
    pub count_out: u32,
    /// Interior, final, base64, recursive body node. The settlement caller must pin all four.
    pub key_hashes: [Field; BOUND_KEY_COUNT],
    pub transport_profile: u32,
    pub mime_state_in_commit: Field,
    pub mime_state_out_commit: Field,
}

/// Exactly Noir's declaration-order public return ABI.
pub fn pack(c: BoundBodyClaim) -> [Field; BOUND_FIELDS] {
    let mut out = [0; BOUND_FIELDS];
    let range = serialize(c.range);
    for i in 0..CLAIM_FIELDS { out[i] = range[i]; }
    let tail = [
        c.payload_start as Field, c.payload_end as Field, c.mime_boundary_commit,
        c.decode_in.phase as Field, c.decode_in.sextet as Field, c.decode_in.padding as Field,
        c.decode_out.phase as Field, c.decode_out.sextet as Field, c.decode_out.padding as Field,
        c.state_in, c.carry_in.value, c.carry_in.len as Field, c.count_in as Field,
        c.state_out, c.carry_out.value, c.carry_out.len as Field, c.count_out as Field,
        c.key_hashes[0], c.key_hashes[1], c.key_hashes[2], c.key_hashes[3],
        c.transport_profile as Field, c.mime_state_in_commit, c.mime_state_out_commit,
    ];
    for i in 0..24 { out[CLAIM_FIELDS + i] = tail[i]; }
    out
}

pub fn unpack(fields: [Field; BOUND_FIELDS]) -> BoundBodyClaim {
    let mut range = [0; CLAIM_FIELDS];
    for i in 0..CLAIM_FIELDS { range[i] = fields[i]; }
    let mut t = [0; 24];
    for i in 0..24 { t[i] = fields[CLAIM_FIELDS + i]; }
    let c = BoundBodyClaim {
        range: deserialize(range), payload_start: t[0] as u32, payload_end: t[1] as u32, mime_boundary_commit: t[2],
        decode_in: DecodeState { phase: t[3] as u8, sextet: t[4] as u8, padding: t[5] as u8 },
        decode_out: DecodeState { phase: t[6] as u8, sextet: t[7] as u8, padding: t[8] as u8 },
        state_in: t[9], carry_in: Carry { value: t[10], len: t[11] as u32 }, count_in: t[12] as u32,
        state_out: t[13], carry_out: Carry { value: t[14], len: t[15] as u32 }, count_out: t[16] as u32,
        key_hashes: [t[17], t[18], t[19], t[20]],
        transport_profile: t[21] as u32, mime_state_in_commit: t[22], mime_state_out_commit: t[23],
    };
    assert(pack(c) == fields, "bound claim fields are not canonical");
    c
}

pub fn join(left: BoundBodyClaim, right: BoundBodyClaim) -> BoundBodyClaim {
    assert((left.transport_profile == BOUND_TRANSPORT_PROFILE) & (right.transport_profile == BOUND_TRANSPORT_PROFILE), "body transport profile is not version3");
    assert(left.mime_state_out_commit == right.mime_state_in_commit, "MIME parser state does not chain");
    assert(left.payload_start == right.payload_start, "payload start does not chain");
    assert(left.payload_end == right.payload_end, "payload end does not chain");
    assert(left.mime_boundary_commit == right.mime_boundary_commit, "MIME boundary does not chain");
    assert(left.key_hashes == right.key_hashes, "body verification keys do not chain");
    assert(left.decode_out == right.decode_in, "base64 decoder state does not chain");
    assert(left.state_out == right.state_in, "decoded file state does not chain");
    assert(left.carry_out == right.carry_in, "decoded file carry does not chain");
    assert(left.count_out == right.count_in, "decoded file count does not chain");
    BoundBodyClaim {
        range: fold(left.range, right.range),
        payload_start: left.payload_start, payload_end: left.payload_end, mime_boundary_commit: left.mime_boundary_commit,
        decode_in: left.decode_in, decode_out: right.decode_out,
        state_in: left.state_in, carry_in: left.carry_in, count_in: left.count_in,
        state_out: right.state_out, carry_out: right.carry_out, count_out: right.count_out,
        key_hashes: left.key_hashes, transport_profile: BOUND_TRANSPORT_PROFILE,
        mime_state_in_commit: left.mime_state_in_commit, mime_state_out_commit: right.mime_state_out_commit,
    }
}

pub fn assert_decode_state(state: DecodeState) {
    assert(state.phase < 4, "invalid base64 phase");
    assert(state.sextet < 64, "invalid base64 sextet");
    assert(state.padding <= 2, "invalid base64 padding state");
    assert((state.phase != 0) | (state.sextet == 0), "idle base64 decoder holds a sextet");
    assert((state.padding != 1) | ((state.phase == 3) & (state.sextet == 0)), "invalid pending base64 padding");
    assert((state.padding != 2) | ((state.phase == 0) & (state.sextet == 0)), "invalid closed base64 decoder");
}

pub fn assert_decode_finished(state: DecodeState) {
    assert_decode_state(state);
    assert(state.phase == 0, "payload ends inside a base64 quartet");
    assert(state.padding != 1, "payload is missing its second padding character");
}

/// Close the complete signed body and return (body length, decoded file commitment, file length).
/// The caller still authenticates bh= through DKIM and pins key_hashes before verifying this root.
pub fn assert_root(claim: BoundBodyClaim) -> (u32, Field, u32) {
    let body_len = super::root_checks(claim.range);
    assert(claim.transport_profile == BOUND_TRANSPORT_PROFILE, "body transport profile is not version3");
    assert((claim.range.cand_count == 0) & (claim.range.max_minor == 0), "transport-only body publishes economic figures");
    assert(claim.range.cand_chain_in == claim.range.cand_chain_out, "transport-only candidate placeholder changed");
    assert(claim.range.ref_state_in == claim.range.ref_state_out, "transport-only reference placeholder changed");
    assert(claim.range.inflate_bit_in == claim.range.inflate_bit_out, "transport-only inflate placeholder changed");
    assert(invoice_destination::pack(claim.range.dest) == invoice_destination::pack(invoice_destination::DEST_NONE), "transport-only body publishes a destination");
    assert(claim.range.sender_commit == 0, "transport-only body publishes a sender");
    assert(claim.range.currency_mask == 0, "transport-only body publishes a currency mask");
    assert((claim.range.decoded_commit == 0) & (claim.range.decoded_offset == 0) & (claim.range.decoded_len == 0), "bound body publishes a legacy decoded window");
    assert(claim.payload_start < claim.payload_end, "the attachment payload is empty");
    assert(claim.payload_start >= 4, "payload has no MIME header separator");
    assert(claim.payload_end + 2 <= body_len, "attachment MIME boundary extends past the signed body");
    assert(claim.decode_in == DECODE_START, "base64 decoder does not start clean");
    assert_decode_finished(claim.decode_out);
    assert(claim.state_in == FILE_SEED, "decoded file does not start at FILE_SEED");
    assert(claim.carry_in == NO_CARRY, "decoded file starts with a carry");
    assert(claim.count_in == 0, "decoded file starts after its first byte");
    assert(claim.count_out != 0, "decoded attachment is empty");
    assert(claim.carry_out.len == claim.count_out % 31, "decoded count disagrees with the carry");
    (body_len, file_flush(claim.state_out, claim.carry_out), claim.count_out)
}

/// Hash the actual arrays passed to recursion; the Honk key_hash argument alone is not a binding.
pub fn key_hashes_of(keys: [[Field; VKEY_SIZE]; BOUND_KEY_COUNT]) -> [Field; BOUND_KEY_COUNT] {
    let mut hashes = [0; BOUND_KEY_COUNT];
    for i in 0..BOUND_KEY_COUNT { hashes[i] = commit(keys[i]); }
    hashes
}

pub fn verify_body(
    claim: BoundBodyClaim, proof: [Field; LEAF_PROOF_SIZE], is_node: bool,
    keys: [[Field; VKEY_SIZE]; BOUND_KEY_COUNT], hashes: [Field; BOUND_KEY_COUNT],
) {
    assert(claim.key_hashes == hashes, "body claim names different verification keys");
    assert(claim.range.kind < 3, "body claim has no admitted leaf kind");
    let index = if is_node { 3 } else if claim.range.kind == KIND_FINAL { 1 } else if claim.range.kind == KIND_BASE64 { 2 } else { 0 };
    verify_proof_with_type(keys[index], proof, pack(claim), hashes[index], HONK_IDENTIFIER);
}

mod tests;
