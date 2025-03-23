mod test;
mod verifyPassportOLD;

use dep::aztec::macros::aztec;

//This is the identity registry contract.
//has a 1:1 mapping between a zkpassportID and a user address.
//should be able to be linked, unlinked, needs to verfiy the proof in the function

#[aztec]
contract IdentityRegistry {
    use crate::verifyPassportOLD::{
        verify_subproofs,
    };
    use dep::aztec::{
        prelude::{AztecAddress, Map, PublicMutable, SharedMutable},
        macros::{functions::{initializer, internal, private, public, view}, storage::storage},
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_emission::NoteEmission},
        protocol_types::{abis::function_selector::FunctionSelector, traits::{Deserialize, Serialize}},
    };
    use std::{verify_proof, verify_proof_with_type};
    global ZERO_ADDRESS: AztecAddress = AztecAddress::from_field(
        0x0000000000000000000000000000000000000000000000000000000000000000,
    );
    global HONK_IDENTIFIER: u32 = 1;
    global PROOF_SIZE: u32 = 459;
    global VKEY_SIZE: u32 = 128;
    global KEY_HASH: Field = 0;
    global PUBLIC_INPUT_SIZE: u32 = 2;
    global SCHEDULED_DELAY_CHANGE: u32 = 3; 

    // global VALID_CERTIFICATE_REGISTRY_ROOT: [Field; 3] = [
    //     (20192042006788880778219739574377003123593792072535937278552252195461520776494),
    //     (21301853597069384763054217328384418971999152625381818922211526730996340553696),
    //     (10839898448097753834842514286432152806152415606387598803678317315409344029817),
    // ];

    #[derive(Serialize, Deserialize)]
    pub struct SubProofInputs {
        vkeys: Vkeys,
        proofs: Proofs,
        public_inputs: PubInputs
    }

    #[derive(Serialize, Deserialize)]
    pub struct Vkeys{
        vkey_a: [Field; VKEY_SIZE],
        vkey_b: [Field; VKEY_SIZE],
        vkey_c: [Field; VKEY_SIZE],
        vkey_d: [Field; VKEY_SIZE],
    }

    #[derive(Serialize, Deserialize)]
    pub struct Proofs{
        proof_a: [Field; PROOF_SIZE],
        proof_b: [Field; PROOF_SIZE],
        proof_c: [Field; PROOF_SIZE],
        proof_d: [Field; PROOF_SIZE],
    }

    #[derive(Serialize, Deserialize)]
    pub struct PubInputs{
        input_a: [Field; PUBLIC_INPUT_SIZE],
        input_b: [Field; PUBLIC_INPUT_SIZE],
        input_c: [Field; PUBLIC_INPUT_SIZE],
        input_d: [Field; PUBLIC_INPUT_SIZE],
    }

    #[storage]
    struct Storage<Context> {
        admin: PublicMutable<AztecAddress, Context>,
        zkPassportIDtoAddress: Map<Field, SharedMutable<AztecAddress, SCHEDULED_DELAY_CHANGE, Context>, Context>,
        addressToZKPassportID: Map<AztecAddress, SharedMutable<Field, SCHEDULED_DELAY_CHANGE, Context>, Context>,
    }

    #[public]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        storage.admin.write(admin);
    }

    #[public]
    #[view]
    fn is_valid_zkID(zkID: Field) -> bool {
        let mut truth = false;
        let address = storage.zkPassportIDtoAddress.at(zkID).get_current_value();
        if address != ZERO_ADDRESS {
            truth = true;
        }
        truth
    }
    

    #[public]
    #[view]
    fn is_valid_address(address: AztecAddress) -> bool {
        let mut truth = false;
        let zkID = storage.addressToZKPassportID.at(address).get_current_value();
        if zkID != 0 {
            truth = true;
        }
        truth
    }

    #[public]
    #[view]
    fn get_address_from_zkID(zkID: Field) -> AztecAddress {
        storage.zkPassportIDtoAddress.at(zkID).get_current_value()
    }

    #[public]
    #[view]
    fn get_zkID_from_address(address: AztecAddress) -> Field {
        storage.addressToZKPassportID.at(address).get_current_value()
    }

    #[private]
    fn verify_zkID(
        circuitInputs: SubProofInputs,
        zk_id: Field,
        add_zkID: bool,
        remove_zkID: bool,
    ) {
        assert(circuitInputs.public_inputs.input_a[1] == circuitInputs.public_inputs.input_b[0], "comm_out of proof_a does not match comm_in of proof_b");
        assert(circuitInputs.public_inputs.input_b[1] == circuitInputs.public_inputs.input_c[0], "comm_out of proof_c does not match comm_in of proof_d");
        // assert(circuitInputs.public_inputs.input_c[1] == circuitInputs.public_inputs.input_d[0], "comm_out of proof_d does not match comm_in of proof_c");
        assert(circuitInputs.public_inputs.input_d[1] == zk_id, "scoped nullifier of proof_d does not match zk_id");
        // Verify all proofs
        std::verify_proof_with_type(
            circuitInputs.vkeys.vkey_a,
            circuitInputs.proofs.proof_a,
            circuitInputs.public_inputs.input_a,
            KEY_HASH,
            HONK_IDENTIFIER,
        );

        std::verify_proof_with_type(
            circuitInputs.vkeys.vkey_b,
            circuitInputs.proofs.proof_b,
            circuitInputs.public_inputs.input_b,
            KEY_HASH,
            HONK_IDENTIFIER,
        );
        std::verify_proof_with_type(
            circuitInputs.vkeys.vkey_c,
            circuitInputs.proofs.proof_c,
            circuitInputs.public_inputs.input_c,
            KEY_HASH,
            HONK_IDENTIFIER,
        );
        std::verify_proof_with_type(
            circuitInputs.vkeys.vkey_d,
            circuitInputs.proofs.proof_d,
            circuitInputs.public_inputs.input_d,
            KEY_HASH,
            HONK_IDENTIFIER,
        );
        
        // Add the zkID to storage
        let address = context.msg_sender();

        if remove_zkID & !add_zkID {
            IdentityRegistry::at(context.this_address())._remove_zkID(zk_id, address).enqueue(&mut context);
        }
        else {
            IdentityRegistry::at(context.this_address())._add_zkID(zk_id, address).enqueue(&mut context);
        }
    }


    #[public]
    #[internal]
    fn _add_zkID(zk_id: Field, address: AztecAddress) {
        storage.zkPassportIDtoAddress.at(zk_id).schedule_value_change(address);
        storage.addressToZKPassportID.at(address).schedule_value_change(zk_id);
    }

    #[public]
    #[internal]
    fn _remove_zkID(zk_id: Field, address: AztecAddress) {
        storage.zkPassportIDtoAddress.at(zk_id).schedule_value_change(ZERO_ADDRESS);
        storage.addressToZKPassportID.at(address).schedule_value_change(0);
    }

    #[public]
    fn remove_zkID_with_address() {
        let address = context.msg_sender();
        let passport_id = storage.addressToZKPassportID.at(address).get_current_value();
        if passport_id != 0 {
            storage.zkPassportIDtoAddress.at(passport_id).schedule_value_change(ZERO_ADDRESS);
            storage.addressToZKPassportID.at(address).schedule_value_change(0);
        }
        else {
            assert(false, "No zkID found for address");
        }
    }

}

