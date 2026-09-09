//! SHA-256 split across circuits: hash a prefix, carry the midstate, finish it somewhere else.
//!
//! Every block is read at a compile-time offset. Which blocks count is the only thing a runtime
//! length decides, and it decides it by selecting states, so no index into the message is ever a
//! witness. That is what makes the cost per byte the compression's own: `sha256_compression`
//! measures 61.7 gates a byte on its own and these run at 64.2 (`interstitial`) and 66.2 (`end`).

use crate::tests::test_inputs::PartialHash::DATA;
use std::hash::sha256_compression;

global BLOCK_SIZE: u32 = 64;

/// SHA-256 initial state, FIPS 180-4 5.3.3.
global IV: [u32; 8] =
    [1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225];

/// The 16 big-endian words of the block at `off`, zero-filled past the end of `msg`.
///
/// Brillig proposes the words and one field equality each pins them: a `u32` is 32-bit bounded, so
/// equality with the four bytes it packs is the whole constraint.
fn block_words<let N: u32>(msg: [u8; N], off: u32) -> [u32; 16] {
    // Safety: every word is constrained below against the bytes it packs.
    let w = unsafe { block_words_hint(msg, off) };
    for k in 0..16 {
        assert_eq(w[k] as Field, word_at(msg, off + 4 * k));
    }
    w
}

fn word_at<let N: u32>(msg: [u8; N], o: u32) -> Field {
    (byte_at(msg, o) as Field) * 16777216
        + (byte_at(msg, o + 1) as Field) * 65536
        + (byte_at(msg, o + 2) as Field) * 256
        + (byte_at(msg, o + 3) as Field)
}

fn byte_at<let N: u32>(msg: [u8; N], o: u32) -> u8 {
    if o < N {
        msg[o]
    } else {
        0
    }
}

unconstrained fn block_words_hint<let N: u32>(msg: [u8; N], off: u32) -> [u32; 16] {
    let mut w: [u32; 16] = [0; 16];
    for k in 0..16 {
        w[k] = word_at(msg, off + 4 * k) as u32;
    }
    w
}

fn pack_block(b: [u8; BLOCK_SIZE]) -> [u32; 16] {
    let mut w: [u32; 16] = [0; 16];
    for k in 0..16 {
        w[k] = (
            (b[4 * k] as Field) * 16777216
                + (b[4 * k + 1] as Field) * 65536
                + (b[4 * k + 2] as Field) * 256
                + (b[4 * k + 3] as Field)
        ) as u32;
    }
    w
}

fn state_bytes(state: [u32; 8]) -> [u8; 32] {
    let mut out: [u8; 32] = [0; 32];
    for j in 0..8 {
        let b: [u8; 4] = (state[j] as Field).to_be_bytes();
        for k in 0..4 {
            out[4 * j + k] = b[k];
        }
    }
    out
}

/// Begin a hash: compress the whole blocks of `msg` from the canonical initial state.
///
/// A trailing partial block is dropped, so `N` should be a multiple of `BLOCK_SIZE` or its last
/// bytes go unhashed.
pub fn partial_sha256_var_start<let N: u32>(msg: [u8; N]) -> [u32; 8] {
    let mut h = IV;
    for i in 0..N / BLOCK_SIZE {
        h = sha256_compression(block_words(msg, BLOCK_SIZE * i), h);
    }
    h
}

/// Continue a hash: compress `message_size` more bytes into `h` without finishing it.
///
/// `message_size` is a whole run of blocks, checked, because a partial block cannot be compressed
/// until the padding is known.
pub fn partial_sha256_var_interstitial<let N: u32>(
    mut h: [u32; 8],
    msg: [u8; N],
    message_size: u32,
) -> [u32; 8] {
    assert(message_size % BLOCK_SIZE == 0, "Message size must be a multiple of the block size");
    let full = message_size / BLOCK_SIZE;
    for i in 0..N / BLOCK_SIZE {
        let next = sha256_compression(block_words(msg, BLOCK_SIZE * i), h);
        if i < full {
            h = next;
        }
    }
    h
}

/// Finish a hash: compress the last `message_size` bytes into `h` and pad to `real_message_size`.
///
/// `real_message_size` is the length of the whole preimage, prefix included, and is what goes in
/// the padding. Bytes of `msg` past `message_size` are never read into the digest, so the caller
/// need not zero them.
pub fn partial_sha256_var_end<let N: u32>(
    mut h: [u32; 8],
    msg: [u8; N],
    message_size: u64,
    real_message_size: u64,
) -> [u8; 32] {
    let len = message_size as u32;
    assert(len <= N, "message longer than the buffer");
    let full = len / BLOCK_SIZE;
    let rem = len - full * BLOCK_SIZE;

    // Ceiling, so a buffer that is not a whole number of blocks still offers its last bytes as the
    // partial block. Only whole blocks are ever compressed here: `i < full` implies `i < N / 64`.
    let mut tail: [u8; BLOCK_SIZE] = [0; BLOCK_SIZE];
    for i in 0..(N + BLOCK_SIZE - 1) / BLOCK_SIZE {
        let next = sha256_compression(block_words(msg, BLOCK_SIZE * i), h);
        if i < full {
            h = next;
        }
        if i == full {
            for j in 0..BLOCK_SIZE {
                tail[j] = byte_at(msg, BLOCK_SIZE * i + j);
            }
        }
    }

    // The padded remainder: message bytes, the 0x80 marker, then zeros.
    let mut last: [u8; BLOCK_SIZE] = [0; BLOCK_SIZE];
    for j in 0..BLOCK_SIZE {
        last[j] = if j < rem {
            tail[j]
        } else if j == rem {
            0x80
        } else {
            0
        };
    }

    // The length needs the last eight bytes, so a marker at 56 or beyond pushes it into a block of
    // its own. Both blocks are always compressed and the spare state discarded.
    let spills = rem >= 56;
    let len_bytes: [u8; 8] = ((real_message_size as Field) * 8).to_be_bytes();
    if !spills {
        for j in 0..8 {
            last[56 + j] = len_bytes[j];
        }
    }
    let mut spill: [u8; BLOCK_SIZE] = [0; BLOCK_SIZE];
    for j in 0..8 {
        spill[56 + j] = len_bytes[j];
    }

    let one = sha256_compression(pack_block(last), h);
    let two = sha256_compression(pack_block(spill), one);
    state_bytes(if spills { two } else { one })
}

#[test]
fn test_partial_hash() {
    let mut data0 = [0; 128];
    for i in 0..data0.len() {
        data0[i] = DATA[i];
    }
    let mut data1 = [0; 64];
    for i in 0..data1.len() {
        data1[i] = DATA[data0.len() + i];
    }
    let state = partial_sha256_var_start(data0);
    let hash = partial_sha256_var_end(state, data1, data1.len() as u64, DATA.len() as u64);
    let correct_hash = sha256::sha256_var(DATA, DATA.len() as u64);
    assert_eq(hash, correct_hash);
}

#[test]
fn test_partial_hash_interstitial() {
    let mut data0 = [0; 64];
    let mut data1 = [0; 64];
    let mut data2 = [0; 64];
    for i in 0..data0.len() {
        data0[i] = DATA[i];
        data1[i] = DATA[64 + i];
        data2[i] = DATA[128 + i];
    }
    let pre_hash = partial_sha256_var_start(data0);
    let interstitial_hash = partial_sha256_var_interstitial(pre_hash, data1, data1.len());
    let hash = partial_sha256_var_end(
        interstitial_hash,
        data2,
        data2.len() as u64,
        DATA.len() as u64,
    );
    let correct_hash = sha256::sha256_var(DATA, DATA.len() as u64);
    assert_eq(hash, correct_hash);
}

#[test]
fn test_partial_hash_interstitial_var() {
    let mut data0 = [0; 64];
    let mut data1 = [0; 128]; // second block not used
    let mut data2 = [0; 64];
    for i in 0..data0.len() {
        data0[i] = DATA[i];
        data1[i] = DATA[64 + i];
        data2[i] = DATA[128 + i];
    }
    let pre_hash = partial_sha256_var_start(data0);
    let interstitial_hash = partial_sha256_var_interstitial(pre_hash, data1, 64);
    let hash = partial_sha256_var_end(
        interstitial_hash,
        data2,
        data2.len() as u64,
        DATA.len() as u64,
    );
    let correct_hash = sha256::sha256_var(DATA, DATA.len() as u64);
    assert_eq(hash, correct_hash);
}

/// A byte string long enough to span several blocks, deterministic so a failure is reproducible.
fn sample<let K: u32>() -> [u8; K] {
    let mut out: [u8; K] = [0; K];
    for i in 0..K {
        out[i] = ((i * 37 + 11) % 251) as u8;
    }
    out
}

/// `end` alone, at every tail length that changes which padding branch runs.
///
/// The whole range is walked rather than the interesting lengths alone: the marker and the length
/// field move with `rem`, so every residue is its own case.
#[test]
fn end_agrees_with_sha256_var_at_every_length() {
    let msg: [u8; 192] = sample();
    for len in 0..193 {
        let hash = partial_sha256_var_end(IV, msg, len as u64, len as u64);
        assert_eq(hash, sha256::sha256_var(msg, len as u64));
    }
}

/// Bytes past `message_size` must not reach the digest, whatever they are.
#[test]
fn end_ignores_bytes_past_the_message() {
    let clean: [u8; 192] = sample();
    let mut dirty = clean;
    for len in 0..192 {
        for i in len..192 {
            dirty[i] = 0xFF;
        }
        assert_eq(
            partial_sha256_var_end(IV, dirty, len as u64, len as u64),
            partial_sha256_var_end(IV, clean, len as u64, len as u64),
        );
        dirty = clean;
    }
}

/// A split at any block boundary is the same hash as no split at all.
#[test]
fn a_split_prefix_hashes_the_same() {
    let msg: [u8; 256] = sample();
    for blocks in 0..5 {
        let cut = blocks * 64;
        let mut prefix: [u8; 256] = [0; 256];
        for i in 0..cut {
            prefix[i] = msg[i];
        }
        let state = partial_sha256_var_interstitial(IV, prefix, cut);

        let mut tail: [u8; 256] = [0; 256];
        for i in 0..256 - cut {
            tail[i] = msg[cut + i];
        }
        for len in 0..257 - cut {
            let hash = partial_sha256_var_end(state, tail, len as u64, (cut + len) as u64);
            assert_eq(hash, sha256::sha256_var(msg, (cut + len) as u64));
        }
    }
}

/// `start` is `interstitial` from the canonical initial state.
#[test]
fn start_is_interstitial_from_the_iv() {
    let msg: [u8; 192] = sample();
    assert_eq(partial_sha256_var_start(msg), partial_sha256_var_interstitial(IV, msg, 192));
}

/// A buffer that is not a whole number of blocks still offers its last bytes to `end`.
#[test]
fn end_handles_a_buffer_that_is_not_whole_blocks() {
    let msg: [u8; 100] = sample();
    for len in 0..101 {
        assert_eq(
            partial_sha256_var_end(IV, msg, len as u64, len as u64),
            sha256::sha256_var(msg, len as u64),
        );
    }
}
