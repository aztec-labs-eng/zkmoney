//! The settle half of a coin that a drand evmnet round decides, for any contract that keeps Doubler's rules: the round a
//! bet targets, the side a round's signature lands on, the nullifier that marks the block holding a bet and the proof
//! of that block's time, and the BLS check in limbs, so a contract can split it over several private calls.
//!
//! These follow packages/contracts/doubler/contracts/doubler_contract exactly, and the SDK's doublerGame.ts mirrors
//! them for both. Doubler keeps its own copies until its next re-pin: moving it onto this library changes its class.
use aztec::{
    context::PrivateContext,
    oracle::get_nullifier_membership_witness::get_nullifier_membership_witness,
    protocol::{
        hash::{poseidon2_hash, poseidon2_hash_with_separator},
        merkle_tree::{membership::check_membership_with_hasher, nullifier_merkle_hash},
        traits::Hash,
    },
};
use bignum::BigNum;
use drand_bn254::{beacon_inputs, final_check, fp12_from_limbs, fp12_to_limbs, Fq, LOOP_STEPS, miller_steps};

/// drand evmnet's seconds per round.
pub global DRAND_PERIOD: u64 = 3;
/// The Miller loop runs in four private calls of this many steps.
pub global MILLER_CHUNK: u32 = LOOP_STEPS / 4;
/// An Fp12 element as noir-bignum limbs: six Fp2 coefficients of two 3-limb Fq each.
pub type Fp12Limbs = [[[u128; 3]; 2]; 6];
/// Separator of the nullifier that marks the block holding a bet: "DBET", as Doubler's.
global BET_SEPARATOR: u32 = 0x44424554;

/// The BLS check's first piece: the signature is canonical and on the curve, and the round hashes to the point the
/// Miller loop reads. Returns the loop's inputs as limbs.
pub fn beacon_input_limbs(round: u64, sig_x: [u128; 3], sig_y: [u128; 3]) -> [[u128; 3]; 4] {
    beacon_inputs(round, Fq::from_limbs(sig_x), Fq::from_limbs(sig_y)).map(|x: Fq| x.get_limbs())
}

/// MILLER_CHUNK steps of the Miller loop from START. Four chunks from f = c_inv run the whole loop.
pub fn miller_chunk<let START: u32>(
    f: Fp12Limbs,
    loop_in: [[u128; 3]; 4],
    c: Fp12Limbs,
    c_inv: Fp12Limbs,
) -> Fp12Limbs {
    fp12_to_limbs(miller_steps::<START, MILLER_CHUNK>(
        fp12_from_limbs(f),
        loop_in.map(|x| Fq::from_limbs(x)),
        fp12_from_limbs(c),
        fp12_from_limbs(c_inv),
    ))
}

/// The BLS check's last piece: the residue check that closes the Miller loop.
pub fn final_check_limbs(f: Fp12Limbs, c: Fp12Limbs, c_inv: Fp12Limbs, s_idx: u8) {
    final_check(fp12_from_limbs(f), fp12_from_limbs(c), fp12_from_limbs(c_inv), s_idx);
}

/// The first drand evmnet round published at or after time t. Round r is published at genesis + (r - 1) period.
pub fn round_at_or_after(genesis: u64, t: u64) -> u64 {
    let elapsed = t - genesis;
    (elapsed + DRAND_PERIOD - 1) / DRAND_PERIOD + 1
}

/// The coin lands heads when the low bit of a Poseidon2 hash of the signature's limbs is 1.
pub fn heads_from_signature(sig_x: [u128; 3], sig_y: [u128; 3]) -> bool {
    let mut inputs = [0; 6];
    for i in 0..3 {
        inputs[i] = sig_x[i] as Field;
        inputs[3 + i] = sig_y[i] as Field;
    }
    let bytes: [u8; 32] = poseidon2_hash(inputs).to_le_bytes();
    (bytes[0] & 1) == 1
}

/// Marks the block holding bet `n`. A contract pushes it unsiloed; the kernel silos it with the contract's address.
pub fn bet_nullifier(n: u64) -> Field {
    poseidon2_hash_with_separator([n as Field], BET_SEPARATOR)
}

/// The timestamp of block `number`, after proving that `siloed_nullifier` was inserted in that block: its index in the
/// nullifier tree lies between where the previous block's tree ended and where this block's tree ended. The membership
/// proof is against the transaction's anchor, and leaf indices never move, so a bet settles the same way however long
/// after it, and no node has to keep old tree state.
pub fn block_timestamp_of(context: &mut PrivateContext, number: u32, siloed_nullifier: Field) -> u64 {
    assert(number > 0, "bet block required");
    let anchor = context.get_anchor_block_header();
    let block = context.get_block_header_at(number);
    let before = context.get_block_header_at(number - 1);
    // Safety: the witness only has to make the membership proof below pass.
    let (leaf, witness) = unsafe { get_nullifier_membership_witness(anchor, siloed_nullifier) };
    assert(
        check_membership_with_hasher(
            leaf.hash(),
            witness,
            anchor.state.partial.nullifier_tree.root,
            nullifier_merkle_hash,
        ),
        "bet not found",
    );
    assert_eq(leaf.nullifier, siloed_nullifier, "bet not found");
    let index = witness.leaf_index as u64;
    assert(
        index >= before.state.partial.nullifier_tree.next_available_leaf_index as u64,
        "bet landed before that block",
    );
    assert(
        index < block.state.partial.nullifier_tree.next_available_leaf_index as u64,
        "bet landed after that block",
    );
    block.timestamp()
}

#[test]
fn a_round_starts_at_genesis() {
    assert_eq(round_at_or_after(100, 100), 1);
    assert_eq(round_at_or_after(100, 101), 2);
    assert_eq(round_at_or_after(100, 103), 2);
    assert_eq(round_at_or_after(100, 104), 3);
}
