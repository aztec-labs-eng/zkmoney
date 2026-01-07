mod types;

use dep::aztec::macros::aztec;

//This is the identity registry contract.
//has a 1:1 mapping between a zkpassportID and a user address.
//should be able to be linked, unlinked, needs to verfiy the proof in the function

// We need to make a proper aztec verifier, checking the certificate root etc.

#[aztec]
contract IdentityRegistry {
    use crate::types::{HONK_IDENTIFIER, ProofInputs};
    use dep::aztec::{
        macros::{functions::{external, initializer, internal, view, only_self}, storage::storage},
        protocol_types::{
            abis::function_selector::FunctionSelector,
            address::AztecAddress,
            traits::{FromField, ToField},
            contract_class_id::ContractClassId,
            constants::CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS,
        },
        state_vars::{Map, PublicMutable},
    };
    use std::verify_proof_with_type;
    use contract_instance_registry::ContractInstanceRegistry;

    global ZERO_ADDRESS: AztecAddress = AztecAddress::from_field(
        0x0000000000000000000000000000000000000000000000000000000000000000,
    );
    global ZERO_FIELD: Field = 0x0000000000000000000000000000000000000000000000000000000000000000;

    #[storage]
    struct Storage<Context> {
        admin: PublicMutable<AztecAddress, Context>,
        zkPassportIDtoAddress: Map<Field, PublicMutable<AztecAddress, Context>, Context>,
        addressToZKPassportID: Map<AztecAddress, PublicMutable<Field, Context>, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        self.storage.admin.write(admin);
    }

    /// Upgradability methods
    #[external("public")]
    fn upgrade_contract(new_contract_class_id: Field) {
        let sender = self.context.msg_sender().unwrap();
        let admin = self.storage.admin.read();
        assert(sender == admin, "only admin can upgrade contract");
        self.call(ContractInstanceRegistry::at(CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS).update(
            ContractClassId::from_field(new_contract_class_id),
        ));
    }

    // TESTING
    #[external("public")]
    fn set_update_delay(new_delay: u64) {
        let sender = self.context.msg_sender().unwrap();
        let admin = self.storage.admin.read();
        assert(sender == admin, "only admin can upgrade contract");
        self.call(ContractInstanceRegistry::at(CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS)
            .set_update_delay(new_delay));
    }

    #[external("public")]
    #[view]
    fn get_update_delay() -> u64 {
        let sender = self.context.msg_sender().unwrap();
        let admin = self.storage.admin.read();
        assert(sender == admin, "only admin can read the update delay");
        // TODO: include auth
        self.view(ContractInstanceRegistry::at(CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS)
            .get_update_delay())
    }

    #[external("public")]
    #[view]
    fn is_valid_zkID(zkID: Field) -> bool {
        let mut truth = false;
        let address = self.storage.zkPassportIDtoAddress.at(zkID).read();
        if address != ZERO_ADDRESS {
            truth = true;
        }
        truth
    }

    #[external("public")]
    #[view]
    fn is_valid_address(address: AztecAddress) -> bool {
        let mut truth = false;
        let zkID = self.storage.addressToZKPassportID.at(address).read();
        if zkID != 0 {
            truth = true;
        }
        truth
    }

    #[external("public")]
    #[view]
    fn get_address_from_zkID(zkID: Field) -> AztecAddress {
        self.storage.zkPassportIDtoAddress.at(zkID).read()
    }

    #[external("public")]
    #[view]
    fn get_zkID_from_address(address: AztecAddress) -> Field {
        self.storage.addressToZKPassportID.at(address).read()
    }

    #[external("private")]
    fn verify_zkID(circuitInputs: ProofInputs, zk_id: Field, add_zkID: bool, remove_zkID: bool) {
        //will need to add root certificate registry here

        assert(
            circuitInputs.public_inputs[6] == zk_id,
            "scoped nullifier of proof_d does not match zk_id",
        );

        // // Verify all proofs
        // verify_proof_with_type(
        //     circuitInputs.vkey,
        //     circuitInputs.proof,
        //     circuitInputs.public_inputs,
        //     circuitInputs.vkey_hash,
        //     HONK_IDENTIFIER,
        // );

        // Add the zkID to storage
        let address = self.msg_sender().unwrap();

        if remove_zkID & !add_zkID {
            self.enqueue_self._remove_zkID(zk_id);
        } else {
            self.enqueue_self._add_zkID(zk_id, address);
        }
    }

    #[external("public")]
    #[only_self]
    fn _add_zkID(zk_id: Field, address: AztecAddress) {
        //read the current zkID for the address
        let current_address_to_zkID = self.storage.addressToZKPassportID.at(address).read();
        let current_zkID_to_address = self.storage.zkPassportIDtoAddress.at(zk_id).read();

        assert(current_address_to_zkID == 0, "zkID already exists for address");
        assert(current_zkID_to_address == ZERO_ADDRESS, "address already exists for zkID");

        self.storage.zkPassportIDtoAddress.at(zk_id).write(address);
        self.storage.addressToZKPassportID.at(address).write(zk_id);
    }

    #[external("public")]
    #[only_self]
    fn _remove_zkID(zk_id: Field) {
        let address = self.storage.zkPassportIDtoAddress.at(zk_id).read();
        assert(address != ZERO_ADDRESS, "No address found for zkID");

        self.storage.zkPassportIDtoAddress.at(zk_id).write(ZERO_ADDRESS);
        self.storage.addressToZKPassportID.at(address).write(0);
    }

    #[external("public")]
    fn remove_zkID_with_address() {
        let address = self.msg_sender().unwrap();
        let passport_id = self.storage.addressToZKPassportID.at(address).read();
        if passport_id != 0 {
            self.storage.zkPassportIDtoAddress.at(passport_id).write(ZERO_ADDRESS);
            self.storage.addressToZKPassportID.at(address).write(0);
        } else {
            assert(false, "No zkID found for address");
        }
    }

}
