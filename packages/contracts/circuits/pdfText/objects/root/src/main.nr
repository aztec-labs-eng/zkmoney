//! The objects lane's one proof: the whole walk, from the file to the last table slot, closed.
//!
//! Public inputs, in the order `invoice_escrow::attachment::unpack_bound_objects` reads them:
//!
//!     0  fonts_commit
//!     1  pages_commit
//!     2  file_commit, the sponge over the file the walk read
//!     3  file_len, which the body's chain has to have covered
//!
//! Two children, each a leaf or a node under a key in `keys::ADMITTED`, which
//! `scripts/objectsKeys.ts` writes from the compiled leaves and node.

mod keys;

use invoice_claim::recursion::{LEAF_PROOF_SIZE, VKEY_SIZE};
use keys::ADMITTED;
use pdf_objects::fold::{close, commit, join, State, STATE_START, Step};
use pdf_objects::recursion::{keys_commit, verify_step};

fn main(
    left: Step,
    left_proof: [Field; LEAF_PROOF_SIZE],
    left_vk: [Field; VKEY_SIZE],
    right: Step,
    right_proof: [Field; LEAF_PROOF_SIZE],
    right_vk: [Field; VKEY_SIZE],
    last: State,
) -> pub (Field, Field, Field, Field) {
    verify_step(left, left_proof, left_vk, ADMITTED);
    verify_step(right, right_proof, right_vk, ADMITTED);
    assert(left.keys_commit == keys_commit(ADMITTED), "objects step names other keys");
    let whole = join(left, right);
    assert(whole.state_in == STATE_START, "the walk does not start at the file");
    assert(whole.state_out == commit(last), "the last state is not the walk's");
    close(last)
}
