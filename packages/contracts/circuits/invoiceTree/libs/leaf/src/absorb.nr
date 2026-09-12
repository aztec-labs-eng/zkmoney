//! `invoice_commit::file_absorb` rolled, for every caller that absorbs a file's bytes.
//!
//! The three reach the same state over the same bytes and are one statement; `tests` holds them to
//! each other at every carry length and every length, and a change to any of them owes that test.
//!
//! Why there are three. `file_absorb` closes a pack whenever the byte count reaches `PACK_BYTES`,
//! and emits a permutation at every byte to keep the one in thirty-one that fires. Those fold away
//! only where the byte count is known at every step, which a runtime length denies: `live = i < len`
//! is witness-dependent, so `held` and `full` are too and every permutation survives. That is a
//! million gates over the 9,888 bytes a base64 chunk decodes.
//!
//! `file_absorb_rolled` rolls the pack starting at every byte forward in linear arithmetic instead —
//! `roll[i + 1] = (roll[i] - bytes[i] * 256^30) * 256 + bytes[i + 31]` — and reads out only the
//! packs a close lands on, so the permutations run a pack at a time. A witnessed carry moves `off`
//! and every roll index with it, which is what a roll over every byte is for.
//!
//! `file_absorb_aligned` is for a caller that carries nothing in, whose packs therefore all start at
//! a multiple of `PACK_BYTES`. It reads one roll entry in thirty-one, so it builds those packs and
//! holds no roll. The roll it skips is an array as wide as the file with a loop as long, which the
//! compiler rewrites per byte, and that is what kept `objects_file` from compiling at `FILE_MAX`.
//! Measured at `bb gates`, bb 5.2.0-nightly.20260807:
//!
//!       957,056   a permutation a byte, over a chunk's 9,888 decoded bytes
//!       129,032   rolled, a permutation a pack, the same bytes, carry a witness
//!          8.90   gates a byte of `objects_file` whole, rolled with a constant carry
//!          6.02   gates a byte of `objects_file` whole, aligned

use invoice_commit::{Carry, PACK_BYTES};
use poseidon::poseidon2::Poseidon2;

/// Powers of 256, for the pack rolled across the window.
global BYTE_POW: [Field; PACK_BYTES + 1] = build_byte_pow();

fn build_byte_pow() -> [Field; PACK_BYTES + 1] {
    let mut t: [Field; PACK_BYTES + 1] = [1; PACK_BYTES + 1];
    for i in 1..PACK_BYTES + 1 {
        t[i] = t[i - 1] * 256;
    }
    t
}

/// The pack starting at each byte: `bytes[i .. i + PACK_BYTES)` packed high to low, zero past the
/// end. One multiply and one add a byte, which is what lets the absorb permute a pack at a time
/// rather than a byte at a time. A leaf that also commits to a window of these bytes reads that
/// window's packs out of the same roll.
pub fn roll_of<let N: u32>(bytes: [Field; N]) -> [Field; N + PACK_BYTES] {
    let top = BYTE_POW[PACK_BYTES - 1];
    let mut roll: [Field; N + PACK_BYTES] = [0; N + PACK_BYTES];
    let mut p: Field = 0;
    for j in 0..PACK_BYTES {
        p = p * 256 + if j < N { bytes[j] } else { 0 };
    }
    roll[0] = p;
    for i in 0..N + PACK_BYTES - 1 {
        let out = if i < N { bytes[i] } else { 0 };
        let into = if i + PACK_BYTES < N { bytes[i + PACK_BYTES] } else { 0 };
        p = (p - out * top) * 256 + into;
        roll[i + 1] = p;
    }
    roll
}

/// Absorb `bytes[0 .. len)` after whatever the carry holds, and return the state and the new carry.
///
/// Bytes arrive as fields because a base64 leaf decodes them into fields; each must be below 256.
pub fn file_absorb_carried<let N: u32>(
    state: Field,
    carry: Carry,
    bytes: [Field; N],
    len: u32,
) -> (Field, Carry) {
    file_absorb_rolled(state, carry, bytes, len, roll_of(bytes))
}

/// The same, over a roll the caller already holds, so a leaf that both absorbs and commits to these
/// bytes builds one roll and pays for it once.
pub fn file_absorb_rolled<let N: u32>(
    state: Field,
    carry: Carry,
    bytes: [Field; N],
    len: u32,
    roll: [Field; N + PACK_BYTES],
) -> (Field, Carry) {
    assert(carry.len < PACK_BYTES, "a carry holds less than a pack");
    // What the carry leaves of its open pack.
    let off = PACK_BYTES - carry.len;

    let mut head = carry.value;
    let mut head_len = carry.len;
    for j in 0..PACK_BYTES {
        let take = (j < off) & (j < len) & (j < N);
        let b = if j < N { bytes[j] } else { 0 };
        head = if take { head * 256 + b } else { head };
        head_len += take as u32;
    }
    let head_full = head_len == PACK_BYTES;

    let rest = if len > off { len - off } else { 0 };
    let whole = rest / PACK_BYTES;
    let tail_len = rest % PACK_BYTES;

    let mut s = state;
    let closed = Poseidon2::hash([s, head, PACK_BYTES as Field], 3);
    s = if head_full { closed } else { s };
    for q in 0..(N + PACK_BYTES - 1) / PACK_BYTES {
        let absorbed = Poseidon2::hash([s, roll[off + q * PACK_BYTES], PACK_BYTES as Field], 3);
        s = if q < whole { absorbed } else { s };
    }

    // The bytes past the last whole pack, read out of `bytes` rather than divided out of a roll: a
    // Field quotient is a modular inverse, not a truncation.
    let tail_at = off + whole * PACK_BYTES;
    let mut tail: Field = 0;
    for j in 0..PACK_BYTES {
        let at = tail_at + j;
        let idx = if at < N { at } else { 0 };
        let b = if (j < tail_len) & (at < N) { bytes[idx] } else { 0 };
        tail = if j < tail_len { tail * 256 + b } else { tail };
    }

    if head_full {
        (s, Carry { value: tail, len: tail_len })
    } else {
        (s, Carry { value: head, len: head_len })
    }
}

/// The same over a carry known empty when the circuit is built.
///
/// Every pack the absorb closes then starts at a multiple of `PACK_BYTES`, so each is packed
/// straight out of `bytes` and no roll is held at all. A roll carries the pack starting at *every*
/// byte, which is what a witnessed `off` needs and what a caller absorbing a whole file from
/// nothing reads one entry of in thirty-one.
pub fn file_absorb_aligned<let N: u32>(state: Field, bytes: [u8; N], len: u32) -> (Field, Carry) {
    let whole = len / PACK_BYTES;
    let tail_len = len % PACK_BYTES;

    let mut s = state;
    // The pack the tail falls in, kept as the packs go by. Reading it back out of `bytes` at a
    // witnessed index would put the whole file in a memory block instead.
    let mut held: Field = 0;
    for q in 0..(N + PACK_BYTES - 1) / PACK_BYTES {
        let mut acc: Field = 0;
        for j in 0..PACK_BYTES {
            let k = q * PACK_BYTES + j;
            acc = acc * 256 + if k < N { bytes[k] as Field } else { 0 };
        }
        let absorbed = Poseidon2::hash([s, acc, PACK_BYTES as Field], 3);
        s = if q < whole { absorbed } else { s };
        held = if q == whole { acc } else { held };
    }

    // The tail is that pack's high `tail_len` bytes, taken by decomposition because a Field quotient
    // is a modular inverse, not a truncation.
    let held_bytes: [u8; PACK_BYTES] = held.to_be_bytes();
    let mut tail: Field = 0;
    for j in 0..PACK_BYTES {
        tail = if j < tail_len { tail * 256 + held_bytes[j] as Field } else { tail };
    }
    (s, Carry { value: tail, len: tail_len })
}

mod tests {
    use super::{file_absorb_aligned, file_absorb_carried};
    use invoice_commit::{Carry, file_absorb, NO_CARRY, PACK_BYTES};

    fn fields<let N: u32>(from: u32) -> [Field; N] {
        let mut out: [Field; N] = [0; N];
        for i in 0..N {
            out[i] = (((from + i) * 7 + 3) % 256) as Field;
        }
        out
    }

    /// The leaves absorb with the carried shape and the objects lane with the straightforward one,
    /// and the escrow holds the states they reach to each other. So they are one function.
    #[test]
    fn the_carried_absorb_is_invoice_commit_s() {
        let bytes: [Field; 70] = fields(0);
        for cl in 0..PACK_BYTES {
            let carry = Carry { value: if cl == 0 { 0 } else { 9 }, len: cl };
            for len in 0..71 {
                let (sa, ca) = file_absorb(7, carry, bytes, len);
                let (sb, cb) = file_absorb_carried(7, carry, bytes, len);
                assert_eq(sa, sb);
                assert_eq(ca, cb);
            }
        }
    }

    /// A window narrower than a pack, which the chain is cut on where a chunk strands a few bytes.
    #[test]
    fn the_carried_absorb_agrees_on_a_short_window() {
        let bytes: [Field; 7] = fields(0);
        for cl in 0..PACK_BYTES {
            let carry = Carry { value: if cl == 0 { 0 } else { 5 }, len: cl };
            for len in 0..8 {
                let (sa, ca) = file_absorb(3, carry, bytes, len);
                let (sb, cb) = file_absorb_carried(3, carry, bytes, len);
                assert_eq(sa, sb);
                assert_eq(ca, cb);
            }
        }
    }

    fn aligned_agrees<let N: u32>() {
        let mut bytes: [u8; N] = [0; N];
        let mut as_fields: [Field; N] = [0; N];
        for i in 0..N {
            bytes[i] = ((i * 7 + 3) % 256) as u8;
            as_fields[i] = bytes[i] as Field;
        }
        for len in 0..N + 1 {
            let (sa, ca) = file_absorb(7, NO_CARRY, as_fields, len);
            let (sb, cb) = file_absorb_aligned(7, bytes, len);
            assert_eq(sa, sb);
            assert_eq(ca, cb);
        }
    }

    /// The objects lane's file sponge absorbs with the aligned shape, so it owes the same statement.
    /// Three widths: one short of a pack, one a whole number of them, one that strands a tail.
    #[test]
    fn the_aligned_absorb_is_invoice_commit_s() {
        aligned_agrees::<7>();
        aligned_agrees::<93>();
        aligned_agrees::<70>();
    }
}
