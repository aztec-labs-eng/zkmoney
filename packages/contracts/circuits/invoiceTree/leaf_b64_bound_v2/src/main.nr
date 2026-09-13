use invoice_claim::bound::BoundBodyClaim;
use invoice_leaf_lib::LeafWitness;
use invoice_leaf_lib::bound::{BindingWitness, prove_bound_base64};

fn main(witness: LeafWitness, binding: BindingWitness) -> pub BoundBodyClaim {
    prove_bound_base64(witness, binding)
}
