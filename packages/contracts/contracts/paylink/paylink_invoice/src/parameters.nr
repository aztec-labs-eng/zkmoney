//! What every withdrawal tips, as a parameter of the escrow class rather than state: changing it is
//! a new class, and every escrow already funded keeps its own.

/// What every withdrawal tips the L1 processor, in token base units: `WITHDRAW_PROCESSOR_TIP` in
/// `@obsidion/core`.
pub global WITHDRAW_TIP: u128 = 100000000000000000;
