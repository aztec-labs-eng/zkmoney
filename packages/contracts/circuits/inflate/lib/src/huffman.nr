//! Canonical Huffman codes from code lengths, RFC 1951 3.2.2.
//!
//! Derived, never witnessed. A witnessed table would let a prover pick which symbol a run of bits
//! means, and the soundness of the whole crate is that the bits leave no choice.

use crate::tables::{MAX_CODE_BITS, POW2, REV7, REV8};

/// What each symbol's code costs and what it looks like on the wire.
pub struct Code<let N: u32> {
    /// Code length. Zero for a symbol the block never uses.
    pub bits: [u32; N],
    /// The code with its own bits flipped, so it compares against stream bits directly.
    pub wire: [Field; N],
}

/// Codes for `bits`, in the order the RFC assigns them.
///
/// Over-subscribed lengths are refused, and refused by `reverse15` rather than by a Kraft sum: a
/// code that does not fit in its own length left-aligns past fifteen bits, and every
/// over-subscription pushes some code past its length. Under-subscription is left alone, because an
/// incomplete canonical code is still prefix-free and prefix-freeness is all the argument needs.
pub fn derive<let N: u32>(bits: [u32; N]) -> Code<N> {
    let mut count: [Field; MAX_CODE_BITS + 1] = [0; MAX_CODE_BITS + 1];
    for symbol in 0..N {
        let length = bits[symbol];
        count[length] += 1;
    }
    count[0] = 0;

    let mut next: [Field; MAX_CODE_BITS + 1] = [0; MAX_CODE_BITS + 1];
    let mut running: Field = 0;
    for length in 1..MAX_CODE_BITS + 1 {
        running = (running + count[length - 1]) * 2;
        next[length] = running;
    }

    let mut wire: [Field; N] = [0; N];
    for symbol in 0..N {
        let length = bits[symbol];
        // Length zero keeps `next[0]` at zero, so an unused symbol left-aligns nothing and its
        // wire value is zero rather than a code some other symbol could also be read as.
        let used: Field = if length == 0 { 0 } else { 1 };
        wire[symbol] = reverse15(next[length] * POW2[MAX_CODE_BITS - length]);
        next[length] += used;
    }
    Code { bits, wire }
}

/// Flip the fifteen bits of a left-aligned code, which is the same as flipping the code itself.
///
/// Refuses anything that does not fit in fifteen bits, which is how an over-subscribed alphabet is
/// caught: its codes no longer fit in the lengths they were assigned.
fn reverse15(padded: Field) -> Field {
    // Safety: the halves are checked to reassemble `padded`, and their range checks are what bound
    // it to fifteen bits.
    let (low, high) = unsafe { halves(padded) };
    let high_field = high as Field;
    high_field.assert_max_bit_size::<7>();
    assert(padded == low as Field + high_field * 256, "code does not fit its own length");
    // Masked so an over-subscribed alphabet fails the range check above rather than reading past
    // the table, which would abort before any assertion could say why.
    REV8[low as u32] * 128 + REV7[(high & 127) as u32]
}

unconstrained fn halves(padded: Field) -> (u8, u8) {
    let whole = padded as u64;
    ((whole % 256) as u8, ((whole / 256) % 256) as u8)
}

/// The identity code a stored block reads its bytes with: eight bits whose value is the byte.
pub fn identity<let N: u32>() -> Code<N> {
    let mut bits: [u32; N] = [0; N];
    let mut wire: [Field; N] = [0; N];
    for symbol in 0..256 {
        bits[symbol] = 8;
        wire[symbol] = symbol as Field;
    }
    Code { bits, wire }
}

/// Pick between two tables. Both are still derived, because a circuit compiles every branch.
pub fn select<let N: u32>(pick: bool, when_true: Code<N>, when_false: Code<N>) -> Code<N> {
    let mut bits: [u32; N] = [0; N];
    let mut wire: [Field; N] = [0; N];
    for symbol in 0..N {
        bits[symbol] = if pick {
            when_true.bits[symbol]
        } else {
            when_false.bits[symbol]
        };
        wire[symbol] = if pick {
            when_true.wire[symbol]
        } else {
            when_false.wire[symbol]
        };
    }
    Code { bits, wire }
}
