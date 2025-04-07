
use dep::authenticator_interface::{Authenticator, INSTALL_KEYS_LEN};
use dep::aztec::{
        prelude::{AztecAddress, Map, PrivateContext, SharedMutable, PrivateImmutable, PublicImmutable, PrivateMutable},
        protocol_types::{traits::{ToField, FromField}, storage::map::derive_storage_slot_in_map},
        encrypted_logs::log_assembly_strategies::default_aes128::note::{encode_and_encrypt_note, encode_and_encrypt_note_unconstrained},
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
    };
use dep::uint_note::uint_note::{PartialUintNote, UintNote};
use crate::KernelAccountWithEmail;


// pub fn set_authenticator_one
// pub fn _enable_authenticator(authenticator: AztecAddress, location: PrivateMutable<UintNote, &mut PrivateContext>, address: AztecAddress, context: &mut PrivateContext) {
//     let note = UintNote::new(1, authenticator);
//     let note_to_emit = location.initialize(note).emit(encode_and_encrypt_note_unconstrained(
//         context,
//         address,
//         address,
//     ));

//     //constrain the note
//     let storage_slot = derive_storage_slot_in_map(KernelAccountWithEmail::storage_layout().authenticator_enabled.slot, address);
//     let mut (retrieved_note, note_hash_for_read_request) : (UintNote, Field) =
//         get_note(context, storage_slot);
    
//     assert(retrieved_note.value == 1, "authenticator not enabled");
// }

//pub fn set_authenticator_zero


// pub fn _install_authenticator(
//     authenticator_address: AztecAddress,
//     signing_pubkeys: [Field; INSTALL_KEYS_LEN],
//     location: PrivateMutable<UintNote, &mut PrivateContext>,
// ) {
//     let is_enabled = location.get_note();
//     if is_enabled.note.value == 0 {
//       Authenticator::at(authenticator_address).install(signing_pubkeys).call(&mut PrivateContext);
//       let new_note = UintNote::new(1, authenticator_address);
//       new_note.emit(encode_and_encrypt_note_unconstrained(
//           &mut context,
//           context.this_address(),
//           context.this_address(),
//       ));

//       //constrain the note
//       let storage_slot = derive_storage_slot_in_map(KernelAccountWithEmail::storage_layout().authenticator_enabled.slot, context.this_address());
//       let mut (retrieved_note, note_hash_for_read_request) =
//           get_note(&mut context, self.storage_slot);
      
//       assert(retrieved_note.value == 1, "authenticator not installed");
//     } else {
//       //emit the note again, authenticator_address);
//       is_enabled.emit(encode_and_encrypt_note_unconstrained(
//           &mut context,
//           context.this_address(),
//           context.this_address(),
//       ));
//       //constrain the note
//       let storage_slot = derive_storage_slot_in_map(KernelAccountWithEmail::storage_layout().authenticator_enabled.slot, context.this_address());
//       let mut (retrieved_note, note_hash_for_read_request) =
//       get_note(&mut context, self.storage_slot);
  
//       assert(retrieved_note.value == 0, "authenticator already installed");
//     }
// }
