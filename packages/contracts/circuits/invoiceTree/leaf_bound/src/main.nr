use invoice_claim::bound::BoundBodyClaim;
use invoice_leaf_lib::LeafWitness;
use invoice_leaf_lib::bound::{BindingWitness, prove_bound_interior};

fn main(witness: LeafWitness, binding: BindingWitness) -> pub BoundBodyClaim {
    prove_bound_interior(witness, binding)
}
