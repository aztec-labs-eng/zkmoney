//! Two adjacent runs of one page's leaves as one.
//!
//! Each child is a page leaf or another node, verified against the key its kind names, and the
//! result is published in the leaf's own shape so its parent, or the escrow, cannot tell the two
//! apart. Everything the fold holds lives in `invoice_page::join`; this file verifies that the two
//! claims were proved.
//!
//! One Ultra recursive verification of a 410-field proof is about 682,000 gates, so two children is
//! what fits under the 1.8M browser wall and a third would not.

use invoice_claim::recursion::{LEAF_PROOF_SIZE, VKEY_SIZE};
use invoice_page::{join, keys_of, PageClaim, verify_page};

fn main(
    left: PageClaim,
    left_proof: [Field; LEAF_PROOF_SIZE],
    left_is_node: bool,
    right: PageClaim,
    right_proof: [Field; LEAF_PROOF_SIZE],
    right_is_node: bool,
    page_vk: [Field; VKEY_SIZE],
    node_vk: [Field; VKEY_SIZE],
) -> pub PageClaim {
    let keys = keys_of(page_vk, node_vk);
    verify_page(left, left_proof, left_is_node, keys);
    verify_page(right, right_proof, right_is_node, keys);
    join(left, right)
}
