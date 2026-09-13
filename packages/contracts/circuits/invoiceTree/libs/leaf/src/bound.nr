//! Decode the exact owned intersection with one authenticated MIME payload. The same decoder runs
//! in swept prefix/final leaves and fast base64 leaves, so no byte relies on a planner's head skip.

use crate::LeafWitness;
use crate::absorb::file_absorb_carried;
use invoice_claim::{RangeClaim, CHUNK_BYTES, KIND_INTERIOR, KIND_FINAL, KIND_BASE64, pack_digest};
use invoice_claim::boundary::{HALO_BACK, HALO_FWD, LEAF_WINDOW, back_halo_commit, fwd_halo_commit, head_commit, tail_commit};
use zkemail::partial_hash::{partial_sha256_var_end, partial_sha256_var_interstitial};
use invoice_claim::bound::{BoundBodyClaim, DecodeState, assert_decode_state, assert_decode_finished};
use invoice_commit::Carry;

/// All bound leaf kinds own at most this many bytes; the continuous decoder is the binding cost.
pub global BOUND_CHUNK_BYTES: u32 = CHUNK_BYTES;
pub global MIME_PREFIX_MAX: u32 = 768;
pub global MIME_BOUNDARY_MAX: u32 = 70;
pub global MIME_FILENAME_MAX: u32 = 128;
pub global MIME_BOUNDARY_TAG: Field = 0x6d696d6562;

pub struct BindingWitness {
    pub payload_start: u32,
    pub payload_end: u32,
    pub decode_in: DecodeState,
    pub state_in: Field,
    pub carry_in: Carry,
    pub count_in: u32,
    pub key_hashes: [Field; 4],
    pub boundary: [u8; MIME_BOUNDARY_MAX],
    pub boundary_len: u32,
    pub filename: [u8; MIME_FILENAME_MAX],
    pub filename_len: u32,
}

pub struct Decoded<let N: u32> {
    pub bytes: [Field; N + 1],
    pub count: u32,
    pub state: DecodeState,
}

global BREAK: u8 = 64;
global PAD: u8 = 65;
global BAD: u8 = 66;
global SEXTET: [u8; 256] = table();

fn table() -> [u8; 256] {
    let mut out = [BAD; 256];
    for i in 0..26 { out[65 + i] = i as u8; out[97 + i] = (26 + i) as u8; }
    for i in 0..10 { out[48 + i] = (52 + i) as u8; }
    out[43] = 62; out[47] = 63; out[13] = BREAK; out[10] = BREAK; out[61] = PAD;
    out
}

/// Decode every character in [from,to), including a quartet split at either chunk edge. Emitted
/// bytes are bounded by construction; canonical padding bits prevent two encodings of a file.
pub fn decode<let N: u32>(chars: [u8; N], from: u32, to: u32, initial: DecodeState) -> Decoded<N / 4 * 3 + 3> {
    assert(from <= to, "base64 interval is reversed");
    assert(to <= N, "base64 interval leaves its owned chunk");
    assert_decode_state(initial);
    let mut state = initial;
    let mut bytes = [0; N / 4 * 3 + 4];
    let mut count: u32 = 0;
    for i in 0..N {
        let live = (i >= from) & (i < to);
        let value = SEXTET[chars[i] as u32];
        assert(!live | (value != BAD), "attachment holds a byte outside the base64 alphabet");
        let letter = live & (value < BREAK);
        let padding = live & (value == PAD);
        assert(!letter | (state.padding == 0), "base64 data appears after padding");
        assert(!padding | (state.padding != 2), "base64 has excess padding");
        assert(!padding | ((state.phase == 2) | (state.phase == 3)), "base64 padding appears at the wrong phase");
        assert(!(padding & (state.phase == 2)) | (state.sextet % 16 == 0), "base64 has nonzero one-byte padding bits");
        assert(!(padding & (state.phase == 3) & (state.padding == 0)) | (state.sextet % 4 == 0), "base64 has nonzero two-byte padding bits");
        let v = if letter { value as Field } else { 0 };
        let byte = if state.phase == 1 {
            state.sextet as Field * 4 + (v as u8 / 16) as Field
        } else if state.phase == 2 {
            (state.sextet % 16) as Field * 16 + (v as u8 / 4) as Field
        } else {
            (state.sextet % 4) as Field * 64 + v
        };
        let emit = letter & (state.phase != 0);
        bytes[count] = if emit { byte } else { 0 };
        count += emit as u32;
        if letter {
            state.phase = if state.phase == 3 { 0 } else { state.phase + 1 };
            state.sextet = if state.phase == 0 { 0 } else { value };
        }
        if padding {
            let first_of_two = state.phase == 2;
            state.phase = if first_of_two { 3 } else { 0 };
            state.sextet = 0;
            state.padding = if first_of_two { 1 } else { 2 };
        }
    }
    Decoded { bytes, count, state }
}

/// MIME framing is checked by the leaf owning each delimiter. The payload begins immediately
/// after the part's blank header line and ends at the next boundary's '--', including its CRLF.
/// These fixed seams disallow a caller selecting only a convenient prefix or suffix of a part.
fn assert_framing<let N: u32>(window: [u8; N], range: RangeClaim, binding: BindingWitness) {
    assert(binding.payload_start >= 4, "payload has no MIME header separator");
    assert(binding.payload_start < binding.payload_end, "the attachment payload is empty");
    let end = range.start_offset + range.byte_len;
    let owns_start = (binding.payload_start >= range.start_offset) & (binding.payload_start < end);
    let owns_end = (binding.payload_end >= range.start_offset) & (binding.payload_end < end);
    let start_at = if owns_start { HALO_BACK + binding.payload_start - range.start_offset } else { 4 };
    let end_at = if owns_end { HALO_BACK + binding.payload_end - range.start_offset } else { 2 };
    assert(!owns_start | ((window[start_at - 4] == 13) & (window[start_at - 3] == 10) & (window[start_at - 2] == 13) & (window[start_at - 1] == 10)), "payload does not follow a MIME header separator");
    assert(!owns_end | ((window[end_at - 2] == 13) & (window[end_at - 1] == 10) & (window[end_at] == 45) & (window[end_at + 1] == 45)), "payload does not end at a MIME boundary");
}

fn literal<let N: u32, let M: u32>(window: [u8; N], at: u32, expected: str<M>) -> u32 {
    let bytes = expected.as_bytes();
    for i in 0..M { assert(window[at + i] == bytes[i], "unsupported canonical MIME envelope"); }
    at + M
}

fn variable<let N: u32, let M: u32>(window: [u8; N], at: u32, expected: [u8; M], len: u32) -> u32 {
    for i in 0..M {
        let live = i < len;
        let index = if live { at + i } else { 0 };
        assert(!live | (window[index] == expected[i]), "MIME boundary or filename differs");
    }
    at + len
}

/// A deliberately narrow, complete MIME grammar. No header is skipped and no preamble, extra
/// part, nonempty text alternative, nested multipart or epilogue is admitted. General MIME is a
/// separate parser profile, not a witness-controlled relaxation of these checks.
fn canonical_mime<let N: u32>(window: [u8; N], range: RangeClaim, binding: BindingWitness) -> Field {
    assert((binding.boundary_len != 0) & (binding.boundary_len <= MIME_BOUNDARY_MAX), "unsupported MIME boundary length");
    for i in 0..MIME_BOUNDARY_MAX {
        let c = binding.boundary[i];
        let safe = ((c >= 65) & (c <= 90)) | ((c >= 97) & (c <= 122)) | ((c >= 48) & (c <= 57)) | (c == 45) | (c == 95) | (c == 61);
        assert(if i < binding.boundary_len { safe } else { c == 0 }, "unsupported MIME boundary character or padding");
    }
    if range.first_index == 0 {
        assert(range.start_offset == 0, "MIME envelope does not start at signed byte zero");
        assert(binding.payload_start <= range.byte_len, "the first leaf must own the complete MIME prefix");
        assert(binding.payload_start <= MIME_PREFIX_MAX, "MIME prefix exceeds the supported profile");
        assert((binding.filename_len != 0) & (binding.filename_len <= MIME_FILENAME_MAX), "unsupported MIME filename length");
        for i in 0..MIME_FILENAME_MAX {
            let c = binding.filename[i];
            let safe = (c >= 32) & (c <= 126) & (c != 34) & (c != 92);
            assert(if i < binding.filename_len { safe } else { c == 0 }, "unsupported MIME filename character or padding");
        }
        let mut at = literal(window, HALO_BACK, "--");
        at = variable(window, at, binding.boundary, binding.boundary_len);
        at = literal(window, at, "\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\n\r\n--");
        at = variable(window, at, binding.boundary, binding.boundary_len);
        at = literal(window, at, "\r\nContent-Type: application/pdf; name=\"");
        at = variable(window, at, binding.filename, binding.filename_len);
        at = literal(window, at, "\"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=\"");
        at = variable(window, at, binding.filename, binding.filename_len);
        at = literal(window, at, "\"\r\n\r\n");
        assert(at == HALO_BACK + binding.payload_start, "MIME prefix does not end at the payload start");
    }
    // The leaf owning the first '-' authenticates the entire closing delimiter through its own
    // bytes and forward halo; the final leaf pins its end to the end of the SHA-256 preimage.
    let body_end = range.start_offset + range.byte_len;
    if (binding.payload_end >= range.start_offset) & (binding.payload_end < body_end) {
        let mut at = literal(window, HALO_BACK + binding.payload_end - range.start_offset, "--");
        at = variable(window, at, binding.boundary, binding.boundary_len);
        let _ = literal(window, at, "--\r\n");
    }
    if range.kind == invoice_claim::KIND_FINAL {
        assert(body_end == binding.payload_end + binding.boundary_len + 6, "MIME closing boundary is not the signed body's end");
    }
    invoice_commit::window_commit(MIME_BOUNDARY_TAG, binding.boundary, binding.boundary_len)
}

fn bind<let N: u32, let W: u32>(range: RangeClaim, chars: [u8; N], window: [u8; W], binding: BindingWitness) -> BoundBodyClaim {
    assert_framing(window, range, binding);
    let mime_boundary_commit = canonical_mime(window, range, binding);
    let end = range.start_offset + range.byte_len;
    let start_at = if binding.payload_start > range.start_offset { binding.payload_start } else { range.start_offset };
    let end_at = if binding.payload_end < end { binding.payload_end } else { end };
    let have = start_at < end_at;
    let from = if have { start_at - range.start_offset } else { 0 };
    let to = if have { end_at - range.start_offset } else { 0 };
    assert(binding.carry_in.len == binding.count_in % 31, "decoded input count disagrees with the carry");
    let decoded = decode(chars, from, to, binding.decode_in);
    if (binding.payload_end >= range.start_offset) & (binding.payload_end <= end) {
        assert_decode_finished(decoded.state);
    }
    let (state_out, carry_out) = file_absorb_carried(binding.state_in, binding.carry_in, decoded.bytes, decoded.count);
    BoundBodyClaim {
        range, payload_start: binding.payload_start, payload_end: binding.payload_end, mime_boundary_commit,
        decode_in: binding.decode_in, decode_out: decoded.state,
        state_in: binding.state_in, carry_in: binding.carry_in, count_in: binding.count_in,
        state_out, carry_out, count_out: binding.count_in + decoded.count,
        key_hashes: binding.key_hashes,
    }
}

/// The owned prefix is read by the existing candidate and destination scanners, with bounds sized
/// for a refusal proof: even one candidate is rejected, and a prefix exceeding the probe budget
/// fails closed. No model or alternate interpretation supplies the empty semantic result.
fn assert_empty_prefix(window: [u8; LEAF_WINDOW], range: RangeClaim, binding: BindingWitness) {
    if range.first_index == 0 {
        let mut prefix = [0; HALO_BACK + MIME_PREFIX_MAX + HALO_FWD];
        for i in 0..HALO_BACK + MIME_PREFIX_MAX + HALO_FWD { prefix[i] = window[i]; }
        let (_, count) = crate::sweep::sweep_window::<HALO_BACK + MIME_PREFIX_MAX + HALO_FWD, MIME_PREFIX_MAX, 32, 1>(prefix, 0, binding.payload_start);
        assert(count == 0, "MIME prefix carries a currency figure");
        let dest = invoice_destination::scan::scan_upto::<HALO_BACK + MIME_PREFIX_MAX + HALO_FWD, HALO_BACK, HALO_BACK + MIME_PREFIX_MAX, 8>(prefix, HALO_BACK + binding.payload_start);
        assert(invoice_destination::pack(dest) == invoice_destination::pack(invoice_destination::DEST_NONE), "MIME prefix carries a payout destination");
    }
}

/// The MIME prefix was exhaustively scanned; the decoder admits no amount separator. A payload
/// '=' can only be followed by its required padding, CR/LF, then the closing boundary, never an
/// introduced bank value. The closing boundary is the same one scanned twice in the prefix and
/// contains no dot, comma, whitespace or currency symbol. Thus every remaining owned offset has
/// the empty verdict of the existing sweep. References preserve the existing scanner's current
/// pass-through semantics; they require a corresponding update if that scanner changes.
fn body_range(witness: LeafWitness, kind: u32) -> (RangeClaim, [u8; LEAF_WINDOW]) {
    assert(witness.byte_len != 0, "a bound body leaf covers no byte");
    assert(witness.byte_len <= BOUND_CHUNK_BYTES, "chunk longer than BOUND_CHUNK_BYTES");
    assert((kind == KIND_FINAL) | (witness.byte_len % 64 == 0), "an interior chunk is not a whole block run");
    assert((witness.sender_at == 0) & (witness.sender_len == 0), "bound MIME body cannot publish a sender hint");
    let sealed = crate::seal(witness.window, witness.byte_len + if kind == KIND_FINAL { 0 } else { HALO_FWD });
    let chars = crate::chunk_of(sealed);
    let sha_state_out = if kind == KIND_FINAL { [0; 8] } else {
        partial_sha256_var_interstitial(witness.sha_state_in, chars, witness.byte_len)
    };
    let body_digest = if kind == KIND_FINAL {
        pack_digest(partial_sha256_var_end(witness.sha_state_in, chars, witness.byte_len as u64, (witness.start_offset + witness.byte_len) as u64))
    } else { [0, 0] };
    (RangeClaim {
        first_index: witness.first_index, chunk_count: 1,
        start_offset: witness.start_offset, byte_len: witness.byte_len,
        sha_state_in: witness.sha_state_in, sha_state_out, kind, body_digest,
        head_commit: head_commit(sealed), fwd_halo_commit: fwd_halo_commit(sealed, witness.byte_len),
        tail_commit: tail_commit(sealed, witness.byte_len), back_halo_commit: back_halo_commit(sealed),
        cand_chain_in: witness.cand_chain_in, cand_chain_out: witness.cand_chain_in,
        cand_count: 0, max_minor: 0,
        ref_state_in: witness.ref_state_in, ref_state_out: crate::sweep::scan_reference(sealed, witness.byte_len, witness.ref_state_in),
        dest: invoice_destination::DEST_NONE,
        inflate_bit_in: witness.inflate_bit_in, inflate_bit_out: crate::sweep::inflate_bits(sealed, witness.byte_len, witness.inflate_bit_in),
        decoded_commit: 0, decoded_offset: 0, decoded_len: 0, sender_commit: 0,
    }, sealed)
}

fn prove_body(witness: LeafWitness, binding: BindingWitness, kind: u32) -> BoundBodyClaim {
    let (range, sealed) = body_range(witness, kind);
    assert_empty_prefix(sealed, range, binding);
    bind(range, crate::chunk_of(sealed), sealed, binding)
}

pub fn prove_bound_interior(witness: LeafWitness, binding: BindingWitness) -> BoundBodyClaim {
    prove_body(witness, binding, KIND_INTERIOR)
}

pub fn prove_bound_final(witness: LeafWitness, binding: BindingWitness) -> BoundBodyClaim {
    prove_body(witness, binding, KIND_FINAL)
}

pub fn prove_bound_base64(witness: LeafWitness, binding: BindingWitness) -> BoundBodyClaim {
    assert(witness.start_offset >= binding.payload_start, "base64 leaf begins before the payload");
    assert(witness.start_offset + witness.byte_len <= binding.payload_end, "base64 leaf ends after the payload");
    prove_body(witness, binding, KIND_BASE64)
}

mod tests;
