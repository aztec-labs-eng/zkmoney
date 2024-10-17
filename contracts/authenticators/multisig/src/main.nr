use dep::aztec::macros::aztec;
mod multisig_note;
mod owner_note;

// aztec codegen ./ -o ../../../src/artifacts

global MAX_WITNESS_LEN: u32 = 500;
global MAX_MULTISIG_OWNERS_LEN: u32 = 10;

#[aztec]
contract MultisigModule {
    use dep::aztec::{
        prelude::{AztecAddress, FunctionSelector, NoteHeader, NoteGetterOptions, Map, PrivateContext, PrivateMutable},
        encrypted_logs::encrypted_note_emission::encode_and_encrypt_note_with_keys,
        keys::getters::get_public_keys,
        oracle::debug_log::{debug_log, debug_log_format},
        macros::{storage::storage, functions::{private, initializer, view, noinitcheck}},
    };

    use dep::authwit::auth_witness::get_auth_witness;
    use dep::value_note::value_note::ValueNote;
    use dep::std;
    use dep::parser::{u8_32_to_field_array, u8_64_to_field_array};
    use crate::owner_note::OwnerNote;
    use crate::multisig_note::MultiSigNote;
    use crate::{MAX_WITNESS_LEN, MAX_MULTISIG_OWNERS_LEN};

    #[storage]
    struct Storage<Context> {
        owners: Map<AztecAddress, Map<AztecAddress, PrivateMutable<OwnerNote, Context>, Context>, Context>,
        multisig_notes: Map<AztecAddress, PrivateMutable<MultiSigNote, Context>, Context>,
        approved_hashes:Map<AztecAddress, Map<Field, Map<AztecAddress, PrivateMutable<ValueNote, Context>, Context>, Context>, Context>, // account -> hash -> owner -> Field(bool)
    }

    // index 0: signer count
    // index 1: thresdhold
    // index 2: secret key
    // index 3~ : owners
    // e.g. [signer len, threshold, owner 1 addr, owner 1 weight, owner 2 addr, owner 2 weight, ...]
    #[private]
    fn install(keys: [Field; 500]) {
        let sender = context.msg_sender();
        let this_keys = get_public_keys(sender);

        let signer_count = keys[0] as u32;
        let thresdhold = keys[1] as u32;
        let secret_key = keys[2];
        debug_log_format("signer_count {}", [signer_count as Field]);
        debug_log_format("thresdhold {}", [thresdhold as Field]);
        debug_log_format("secret_key {}", [secret_key]);

        // iterate keys to store all ower & keyss
        let mut base_owner_index: u8 = 3;
        let mut total_weight: u32 = 0;
        for i in 0..MAX_MULTISIG_OWNERS_LEN {
            debug_log_format("i {}", [i as Field]);
            if i < signer_count {
                let owner_id = i + 1;
                // debug_log_format("owner_id {}", [owner_id as Field]);
                let weight = keys[base_owner_index + 1] as u32;
                // debug_log_format("weight {}", [weight as Field]);
                total_weight = total_weight + weight;
                // debug_log_format("total_weight {}", [total_weight as Field]);

                let owner = AztecAddress::from_field(keys[base_owner_index]);
                debug_log_format("owner {}", [owner.to_field()]);

                let mut owner_note = OwnerNote::new(owner_id, weight, this_keys.npk_m.hash());
                storage.owners.at(sender).at(owner).initialize(&mut owner_note).emit(
                    encode_and_encrypt_note_with_keys(
                        &mut context, 
                        this_keys.ovpk_m, 
                        this_keys.ivpk_m, 
                        sender
                    )
                );
                // if (i == 0) {
                //     debug_log("initialize owner");
                //     storage.owner.initialize(&mut owner_note).emit(
                //         encode_and_encrypt_note_with_keys(
                //             &mut context, 
                //             this_keys.ovpk_m, 
                //             this_keys.ivpk_m, 
                //             sender
                //         )
                //     );
                // } 


                base_owner_index = base_owner_index + 2;
            }
        }

        debug_log_format("total_weight {}", [total_weight as Field]);
        assert(total_weight >= thresdhold, "total weight should be greater than threshold");

        let mut multisig_note = MultiSigNote::new(signer_count, thresdhold, secret_key, this_keys.npk_m.hash());
        storage.multisig_notes.at(sender).initialize(&mut multisig_note).emit(
                    encode_and_encrypt_note_with_keys(
                        &mut context, 
                        this_keys.ovpk_m, 
                        this_keys.ivpk_m, 
                        sender
                    )
        );

        debug_log("install done");

    }

    #[private]
    fn uninstall() {
        let sender = context.msg_sender();
        let this_keys = get_public_keys(sender);

        // TODO 1: delete all owner notes
        // TODO 2: assert if not initialized
        let mut multisig_note = storage.multisig_notes.at(sender).get_note().note;
        multisig_note.signer_count = 0;
        multisig_note.threshold = 0;
        multisig_note.secret_key = 0;
        storage.multisig_notes.at(sender).replace(&mut multisig_note).emit(
                    encode_and_encrypt_note_with_keys(
                        &mut context, 
                        this_keys.ovpk_m, 
                        this_keys.ivpk_m, 
                        sender
            )
        );

    }

    #[private]
    fn approve_hash(account: AztecAddress, hash: Field) {
        debug_log("[multisig] approve_hash...");

        let sender = context.msg_sender();
        let this_keys = get_public_keys(sender);

        let mut owner = storage.owners.at(account).at(sender).get_note().note;
        assert(owner.owner_id > 0, "not owner");

        let mut approve = ValueNote::new(1, this_keys.npk_m.hash());
        storage.approved_hashes.at(account).at(hash).at(sender).initialize_or_replace(&mut approve).emit(
            encode_and_encrypt_note_with_keys(
                &mut context, 
                this_keys.ovpk_m, 
                this_keys.ivpk_m, 
                sender
            )
        );
    }

    #[private]
    fn revoke_approved_hash(account: AztecAddress, hash: Field) {
        debug_log("[multisig] revoke_approved_hash...");

        let sender = context.msg_sender();
        let this_keys = get_public_keys(sender);

        let mut owner = storage.owners.at(account).at(sender).get_note().note;
        assert(owner.owner_id > 0, "not owner");

        let mut approve = storage.approved_hashes.at(account).at(hash).at(sender).get_note().note;
        approve.value = 0;
        storage.approved_hashes.at(account).at(hash).at(sender).replace(&mut approve).emit(
            encode_and_encrypt_note_with_keys(
                &mut context, 
                this_keys.ovpk_m, 
                this_keys.ivpk_m, 
                sender
            )
        );
    }

    // witness: [signer len, type, owner1 address, type, owner2 address, ...signature1, ...signature2, ...]
    // type: 0x00: on-chain, 0x01: off-chain
    // signature: [sig len, ...signature]

    #[private]
    fn validate(outer_hash: Field) -> bool {
        debug_log("[multisig] validate...");

        debug_log_format("outer_hash {}", [outer_hash]);

        let sender = context.msg_sender();
        let this_keys = get_public_keys(sender);

        let multisig_note = storage.multisig_notes.at(sender).get_note().note;

        let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(outer_hash);

        let mut total_auth_weight: u32 = 0;
        let signer_len = witness[0] as u32;
        assert(signer_len <= multisig_note.signer_count, "signer len should be less than signer_count");

        let mut base_index: u32 = 1;
        for i in 0..MAX_MULTISIG_OWNERS_LEN {
            if i < signer_len {
                if (witness[base_index] == 0) {
                    // on-chain
                    let owner_address = AztecAddress::from_field(witness[base_index + 1]);
                    debug_log_format("owner_address {}", [owner_address.to_field()]);
                    let owner = storage.owners.at(sender).at(owner_address).get_note().note;
                    debug_log_format("owner_id {}", [owner.owner_id as Field]);
                    debug_log_format("owner_weight {}", [owner.weight as Field]);
                    assert((owner.owner_id > 0) & (owner.owner_id <= multisig_note.signer_count), "not owner");

                    let approved = storage.approved_hashes.at(sender).at(outer_hash).at(owner_address).get_note().note;
                    debug_log_format("approved {}", [approved.value as Field]);
                    if approved.value == 1 {
                        total_auth_weight = total_auth_weight + owner.weight;
                    }

                } else {
                    // off-chain
                    // not supported yet
                    // calling into other authenticators' validate method
                    // need to be able to access notes in those authenticators.
                }

                debug_log_format("total_auth_weight {}", [total_auth_weight as Field]);

                base_index = base_index + 2;
                debug_log_format("base_index {}", [base_index as Field]);
            }
        }

        debug_log_format("total_auth_weight >= threshold {}", [(total_auth_weight >= multisig_note.threshold) as Field]);

        total_auth_weight >= multisig_note.threshold
    }


    // TODO: additional methods
    // change threshold
    // swap owner
    // add owner
    // remove owner
    // change weight


    // this contract
    unconstrained fn is_installed(account: AztecAddress) -> pub bool {
        storage.multisig_notes.at(account).is_initialized()
    }

    unconstrained fn get_approved_hash(account: AztecAddress, owner: AztecAddress, hash: Field) -> pub Field {
        storage.approved_hashes.at(account).at(hash).at(owner).view_note().value
    }

    // owner note getters
    unconstrained fn get_owner_note(account: AztecAddress, owner: AztecAddress) -> pub OwnerNote {
        storage.owners.at(account).at(owner).view_note()
    }

    unconstrained fn get_owner_id(account: AztecAddress, owner: AztecAddress) -> pub u32 {
        storage.owners.at(account).at(owner).view_note().owner_id
    }

    unconstrained fn get_owner_weight(account: AztecAddress, owner: AztecAddress) -> pub u32 {
        storage.owners.at(account).at(owner).view_note().weight
    }

    // multisig note getters
    unconstrained fn get_multisig_note(account: AztecAddress) -> pub MultiSigNote {
        storage.multisig_notes.at(account).view_note()
    }

    unconstrained fn get_threshold(account: AztecAddress) -> pub u32 {
        storage.multisig_notes.at(account).view_note().threshold
    }

    unconstrained fn get_signer_count(account: AztecAddress) -> pub u32 {
        storage.multisig_notes.at(account).view_note().signer_count
    }

    unconstrained fn get_secret_key(account: AztecAddress) -> pub Field {
        storage.multisig_notes.at(account).view_note().secret_key
    }

}
