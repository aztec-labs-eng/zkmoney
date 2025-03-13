mod test;
mod verifyPassport;

use dep::aztec::macros::aztec;

//This is the identity registry contract.
//has a 1:1 mapping between a zkpassportID and a user address.
//should be able to be linked, unlinked, needs to verfiy the proof in the function

#[aztec]
contract IdentityRegistry {
    use crate::verifyPassport::{
        SubCircuitA, SubCircuitB, SubCircuitC, SubCircuitD, verify_subproofs,
    };
    use dep::aztec::{
        macros::{functions::{initializer, internal, private, public, view}, storage::storage},
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_emission::NoteEmission},
        protocol_types::{abis::function_selector::FunctionSelector, address::AztecAddress},
        state_vars::{Map, PrivateMutable, PublicImmutable, PublicMutable, SharedMutable},
    };
    use std::verify_proof;
    global ZERO_ADDRESS: AztecAddress = AztecAddress::from_field(
        0x0000000000000000000000000000000000000000000000000000000000000000,
    );

    global VALID_CERTIFICATE_REGISTRY_ROOT: [Field; 3] = [
        (20192042006788880778219739574377003123593792072535937278552252195461520776494),
        (21301853597069384763054217328384418971999152625381818922211526730996340553696),
        (10839898448097753834842514286432152806152415606387598803678317315409344029817),
    ];

    #[storage]
    struct Storage<Context> {
        admin: PublicMutable<AztecAddress, Context>,
        zkPassportID: Map<Field, PublicMutable<AztecAddress, Context>, Context>,
        //2-way mapping
    }

    #[public]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        storage.admin.write(admin);
    }

    #[public]
    fn add_zkID(
        circuit_registry_root: Field,
        certificate_registry_root: Field,
        current_date: str<8>,
        dg1_mask: [u8; 95],
        dg1_reveal: [u8; 95],
        service_scope: Field,
        service_subscope: Field,
        scoped_nullifier: Field,
        proof_a: SubCircuitA,
        proof_b: SubCircuitB,
        proof_c: SubCircuitC,
        proof_d: SubCircuitD,
    ) {
        verify_subproofs(
            circuit_registry_root,
            certificate_registry_root,
            current_date,
            dg1_mask,
            dg1_reveal,
            service_scope,
            service_subscope,
            scoped_nullifier,
            proof_a,
            proof_b,
            proof_c,
            proof_d,
        )
    }

}

//actual one
// This circuit aggregates two Honk proof from `assert_statement`.
global SIZE_OF_PROOF_IF_LOGN_IS_28: u32 = 459;
global HONK_IDENTIFIER: u32 = 1;
fn main(
    verification_key: [Field; 128],
    // This is the proof without public inputs attached.
    // This means: the size of this does not change with the number of public inputs.
    proof: [Field; SIZE_OF_PROOF_IF_LOGN_IS_28],
    public_inputs: pub [Field; 1],
    key_hash: Field,
    // The second proof, currently set to be identical
    proof_b: [Field; SIZE_OF_PROOF_IF_LOGN_IS_28],
) {
    let public_input_one = std::verify_proof_with_type(
        verification_key,
        proof,
        public_inputs,
        key_hash,
        HONK_IDENTIFIER,
    );
    std::verify_proof_with_type(
        verification_key,
        proof_b,
        public_inputs,
        key_hash,
        HONK_IDENTIFIER,
    );
}
