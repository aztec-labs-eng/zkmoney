//! Authenticate the signed MIME transport and continuously decode its sole PDF economic document.
pub mod mime;
use crate::LeafWitness;
use crate::absorb::file_absorb_carried;
use invoice_claim::{RangeClaim, CHUNK_BYTES, KIND_INTERIOR, KIND_FINAL, KIND_BASE64, pack_digest};
use invoice_claim::boundary::{HALO_FWD, LEAF_WINDOW, back_halo_commit, fwd_halo_commit, head_commit, tail_commit};
use zkemail::partial_hash::{partial_sha256_var_end, partial_sha256_var_interstitial};
use invoice_claim::bound::{BoundBodyClaim, DecodeState, BOUND_TRANSPORT_PROFILE, assert_decode_state, assert_decode_finished};
use invoice_commit::Carry;

/// Generic MIME structure is parsed in smaller chunks; pure PDF payload retains the fast width.
pub global BOUND_CHUNK_BYTES: u32 = CHUNK_BYTES;
pub global MIME_CHUNK_BYTES: u32 = 1024;
/// Header bytes one generic chunk may hold. The planner cuts a chunk shorter rather than exceed it.
pub global MIME_HEADER_HINT: u32 = 128;
pub global MIME_BOUNDARY_MAX: u32 = 70;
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
    pub mime_in: mime::MimeState,
    /// The chunk's header bytes in order, for `mime::parse_gathered`; empty on the fast path.
    pub headers: [u8; MIME_HEADER_HINT],
    pub header_len: u32,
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


fn bind<let N: u32>(range: RangeClaim, chars: [u8; N], binding: BindingWitness, fast: bool) -> BoundBodyClaim {
    assert(binding.payload_start >= 4, "payload has no MIME header separator");
    assert(binding.payload_start < binding.payload_end, "the attachment payload is empty");
    let mime_boundary_commit = invoice_commit::window_commit(MIME_BOUNDARY_TAG, binding.boundary, binding.boundary_len);
    if range.first_index == 0 {
        assert(binding.mime_in == mime::initial(binding.boundary, binding.boundary_len), "MIME parser does not start at the root boundary");
    }
    let mime_out = if fast {
        mime::fast_payload(chars, range.byte_len, range.start_offset, binding.mime_in)
    } else {
        mime::parse_gathered(chars, range.byte_len, range.start_offset, binding.mime_in, binding.payload_start, binding.payload_end, binding.headers, binding.header_len)
    };
    if range.kind == KIND_FINAL { mime::assert_complete(mime_out); }
    let end = range.start_offset + range.byte_len;
    let start_at = if binding.payload_start > range.start_offset { binding.payload_start } else { range.start_offset };
    let end_at = if binding.payload_end < end { binding.payload_end } else { end };
    let have = start_at < end_at;
    let from = if have { start_at - range.start_offset } else { 0 };
    let to = if have { end_at - range.start_offset } else { 0 };
    assert(binding.carry_in.len == binding.count_in % 31, "decoded input count disagrees with the carry");
    let decoded = decode(chars, from, to, binding.decode_in);
    if (binding.payload_end >= range.start_offset) & (binding.payload_end <= end) { assert_decode_finished(decoded.state); }
    let (state_out, carry_out) = file_absorb_carried(binding.state_in, binding.carry_in, decoded.bytes, decoded.count);
    BoundBodyClaim {
        range, payload_start: binding.payload_start, payload_end: binding.payload_end, mime_boundary_commit,
        decode_in: binding.decode_in, decode_out: decoded.state,
        state_in: binding.state_in, carry_in: binding.carry_in, count_in: binding.count_in,
        state_out, carry_out, count_out: binding.count_in + decoded.count,
        key_hashes: binding.key_hashes, transport_profile: BOUND_TRANSPORT_PROFILE,
        mime_state_in_commit: mime::commit(binding.mime_in), mime_state_out_commit: mime::commit(mime_out),
    }
}

/// RangeClaim is reused for SHA/halo adjacency only. Version3 explicitly carries inert economic
/// placeholders; nonempty cover text, HTML, filenames and other attachments are not the invoice.
fn body_range<let N: u32>(witness: LeafWitness, kind: u32) -> (RangeClaim, [u8; N]) {
    assert(witness.byte_len != 0, "a bound body leaf covers no byte");
    assert(witness.byte_len <= N, "chunk exceeds the bound leaf kind width");
    assert((kind == KIND_FINAL) | (witness.byte_len % 64 == 0), "an interior chunk is not a whole block run");
    assert((witness.sender_at == 0) & (witness.sender_len == 0), "transport-only MIME body cannot publish a sender hint");
    assert(witness.cand_chain_in == invoice_claim::candidate::CAND_CHAIN_SEED, "transport-only candidate placeholder is not canonical");
    assert(witness.ref_state_in == invoice_claim::refscan::REF_STATE_START, "transport-only reference placeholder is not canonical");
    assert(witness.inflate_bit_in == invoice_claim::inflate::INFLATE_BIT_START, "transport-only inflate placeholder is not canonical");
    let sealed = crate::seal(witness.window, witness.byte_len + if kind == KIND_FINAL { 0 } else { HALO_FWD });
    let mut chars = [0; N];
    for i in 0..N { chars[i] = sealed[invoice_claim::boundary::HALO_BACK + i]; }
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
        ref_state_in: witness.ref_state_in, ref_state_out: witness.ref_state_in,
        dest: invoice_destination::DEST_NONE,
        inflate_bit_in: witness.inflate_bit_in, inflate_bit_out: witness.inflate_bit_in,
        decoded_commit: 0, decoded_offset: 0, decoded_len: 0, sender_commit: 0, currency_mask: 0,
    }, chars)
}

pub fn prove_bound_interior(witness: LeafWitness, binding: BindingWitness) -> BoundBodyClaim {
    let (range, chars) = body_range::<MIME_CHUNK_BYTES>(witness, KIND_INTERIOR);
    bind(range, chars, binding, false)
}
pub fn prove_bound_final(witness: LeafWitness, binding: BindingWitness) -> BoundBodyClaim {
    let (range, chars) = body_range::<MIME_CHUNK_BYTES>(witness, KIND_FINAL);
    bind(range, chars, binding, false)
}
pub fn prove_bound_base64(witness: LeafWitness, binding: BindingWitness) -> BoundBodyClaim {
    assert(witness.start_offset >= binding.payload_start, "base64 leaf begins before the payload");
    assert(witness.start_offset + witness.byte_len <= binding.payload_end, "base64 leaf ends after the payload");
    let (range, chars) = body_range::<BOUND_CHUNK_BYTES>(witness, KIND_BASE64);
    bind(range, chars, binding, true)
}

mod tests;
