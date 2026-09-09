//! Gate-count harness for `inflate::verify`, sized for one PDF content stream.
//!
//! The bounds are this lane's measurement point, not a limit of the library: `verify` takes them as
//! generics, so a composing circuit picks its own. Measured at bb 5.2.0, UltraHonk:
//!
//!     1,212,644 gates at the sizes below, which is 74 per byte of plaintext
//!
//! and the marginal costs those decompose into:
//!
//!         24 gates per plaintext byte      the walk that expands the tokens
//!        168 gates per token               the check that they encode back to the stream
//!        3.3 gates per compressed byte
//!     53,700 gates per block slot          a header and the two code tables it derives
//!      7,000 gates fixed                   the constant lookups every check reads
//!
//! Against the classifier's 651 gates per byte, reading a compressed stream costs less than an
//! ninth of what reading the bytes it holds will.
//!
//! `MAX_BLOCKS` at two covers every stream in the invoice corpus. A stream that has been flushed
//! carries an extra empty stored block per flush and needs one slot more.

use inflate::InflateWitness;

global C_MAX: u32 = 4096;
global P_MAX: u32 = 16384;
global MAX_TOKENS: u32 = 4096;
global MAX_BLOCKS: u32 = 2;

fn main(witness: InflateWitness<C_MAX, P_MAX, MAX_TOKENS, MAX_BLOCKS>) {
    inflate::verify(witness);
}
