use dep::aztec::macros::aztec;

#[aztec]
pub contract TwitterTLS {

  use dep::aztec::{
    macros::{
        functions::{external, initializer, internal,},
        storage::storage,
    },
    messages::message_delivery::MessageDelivery,
    protocol_types::{
        address::AztecAddress,
        traits::ToField,
    },
    state_vars::{SinglePrivateImmutable, state_variable::StateVariable},
    utils::comparison::Comparator,
  };
  use dep::token::Token;
  use dep::poseidon::poseidon2::Poseidon2;
  use dep::paylink_note::{
    PaylinkNote, pack_data, unpack_data, _get_note,
    execute_refund_deposit,
    execute_refund_grace_period,
  };
  use dep::att_verifier_lib::{verify_attestation_hashing};
  use router::utils::privately_check_timestamp; // used in claim



  global MAX_CONTENT_LEN: u32 = 1000;
  global MAX_URL_LEN: u32 = 1024;

  global TWITTER_URL: Field = 0x28263c71fcc446892b7941a15b7a273878422d68bbbdea3861414fda87a94849;


  // we will have to hardcode the twitter url
  #[storage]
  struct Storage<Context> {
      /// Single private immutable note that stores the email hash, amount, token, sender, registry address, and owner.
      twitter_tls_note: SinglePrivateImmutable<PaylinkNote, Context>,
  }


  #[external("private")]
  #[initializer]
  fn constructor(
    amount: u128,
    user_hash: Field,
    token: AztecAddress, // will be hardcoded
    from_claimable: u64,
    until_claimable: u64,
  ){
    let sender = self.msg_sender().unwrap();
    let sender_hash = Poseidon2::hash([sender.to_field()], 1);
    let data = pack_data(amount, from_claimable, until_claimable);

    let twitter_tls_note = PaylinkNote {
        hash: user_hash,
        sender_hash,
        data,
    };

    // Emit the note
    self.storage.twitter_tls_note.initialize(twitter_tls_note).deliver(
        MessageDelivery.UNCONSTRAINED_OFFCHAIN, // This is just offchain in the new version
    );

    Token::at(token).transfer_private_to_private(sender, self.address, amount, 0).call(self.context);
  }

  // TODO: Does the timestamp need to be included in here at all?
  #[external("private")]
  fn claim(
      public_key_x: [u8; 32],
      public_key_y: [u8; 32],
      hash: [u8; 32],
      signature: [u8; 64],
      request_url: BoundedVec<u8, MAX_URL_LEN>,
      allowed_url: BoundedVec<u8, MAX_URL_LEN>,
      data_hash: [u8; 32],
      plain_json_response_content: BoundedVec<u8, MAX_CONTENT_LEN>,
      id: Field,
      token: AztecAddress, // TODO: This will be hardcoded
  ) {
    // TODO: Main issue, this just checks that the hashing has been done correctly, and it hasnt been tampered with,
    // it doesnt check that it came from a trusted source.
    // Waiting on the Primus labs people to get back to me.

    let (allowed_url_match, data_hash_field) = verify_attestation_hashing(
        public_key_x,
        public_key_y,
        hash,
        signature,
        request_url,
        allowed_url,
        data_hash,
        plain_json_response_content,
    );

    let sender = self.msg_sender().unwrap();

    assert(allowed_url_match == TWITTER_URL, "Incorrect URL to Claim Payment");

    let note = _get_note(self.context, self.storage.twitter_tls_note.get_storage_slot());

    let (amount_val, from_claimable_val, _) = unpack_data(note.data);

    // Enforce claim window: now >= from_claimable
    privately_check_timestamp(Comparator.GTE, from_claimable_val, self.context);

    assert(note.hash == data_hash_field, "Incorrect ID to Claim Payment");

    let token = Token::at(token);

    token.transfer_private_to_private(self.address, sender, amount_val, 0).call(self.context);

  }

  /// Refund the deposit after the claim window has closed (now > until_claimable)
  #[external("private")]
  fn refund_deposit(token: AztecAddress) {
    let sender = self.msg_sender().unwrap();
    let storage_slot = self.storage.twitter_tls_note.get_storage_slot();
    execute_refund_deposit(sender, self.address, storage_slot, token, self.context);
  }

  /// Refund the deposit during the grace period, before the claim window opens (now < from_claimable)
  #[external("private")]
  fn refund_grace_period(token: AztecAddress) {
    let sender = self.msg_sender().unwrap();
    let storage_slot = self.storage.twitter_tls_note.get_storage_slot();
    execute_refund_grace_period(sender, self.address, storage_slot, token, self.context);
  }

}
