use aztec::macros::aztec;

#[aztec]
pub contract L1TwitterTLS {

  use aztec::{
    macros::{
        functions::{external, initializer, internal, view, noinitcheck},
        storage::storage,
    },
    hash::hash_args,
    context::PrivateContext,
    keys::getters::get_public_keys,
    authwit::{account::AccountActions,
          auth::compute_inner_authwit_hash,
      },
    messages::message_delivery::MessageDelivery,
    protocol::{
        address::{AztecAddress, EthAddress},
        traits::ToField,
        abis::function_selector::FunctionSelector,
    },
        oracle::auth_witness::get_auth_witness,

    state_vars::{SinglePrivateImmutable, StateVariable},
    utils::comparison::Comparator,
  };
  use token::Token;
  use poseidon::poseidon2::Poseidon2;
  use paylink_note::{
    PaylinkNote, pack_data, unpack_data, _get_note,
  };
  use att_verifier_lib::{verify_attestation_hashing};
  use public_checks::utils::privately_check_timestamp; // used in claim
    use token_bridge_interface::TokenBridge;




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
    let sender = self.msg_sender();
    let sender_hash = Poseidon2::hash([sender.to_field()], 1);
    let data = pack_data(amount, from_claimable, until_claimable);

    let twitter_tls_note = PaylinkNote {
        hash: user_hash,
        sender_hash,
        data,
    };

    // Emit the note
    self.storage.twitter_tls_note.initialize(twitter_tls_note).deliver(
        MessageDelivery.OFFCHAIN,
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
      token_bridge_address: AztecAddress,
      l1_chain_id: Field,
      l1_recipient: EthAddress,
      portal: EthAddress,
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

    let sender = self.msg_sender();

    assert(allowed_url_match == TWITTER_URL, "Incorrect URL to Claim Payment");

    let note = _get_note(self.context, self.storage.twitter_tls_note.get_storage_slot());

    let (amount_val, from_claimable_val, _) = unpack_data(note.data);

    // Enforce claim window: now >= from_claimable
    privately_check_timestamp(Comparator.GTE, from_claimable_val, self.context);

    assert(note.hash == data_hash_field, "Incorrect ID to Claim Payment");

    // call the bridge claim contract
    let token_bridge = TokenBridge::at(token_bridge_address);

    //exit to l1
    token_bridge.exit_to_l1_private(token, portal, l1_chain_id, l1_recipient, amount_val, 0).call(
        self.context,
    );
  }

  /// Refund the deposit after the claim window has closed (now > until_claimable)
  #[external("private")]
    fn refund_deposit(token: AztecAddress, token_bridge_address: AztecAddress, l1_chain_id: Field, l1_recipient: EthAddress, portal: EthAddress) {
        let note = _get_note(self.context, self.storage.twitter_tls_note.get_storage_slot());

        let (amount_val, _, until_claimable_val) = unpack_data(note.data);

        let l1_recip_hash = Poseidon2::hash([l1_recipient.to_field()], 1);

        assert(l1_recip_hash == note.sender_hash, "not the correct l1 recipient");

        // Post-claim period: now > until_claimable
        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);

        let token_bridge = TokenBridge::at(token_bridge_address);

        token_bridge.exit_to_l1_private(token, portal, l1_chain_id, l1_recipient, amount_val, 0).call(
            self.context,
        );
    }

    // Refund the deposit during the grace period, before the claim window opens (now < from_claimable)
    #[external("private")]
    fn refund_grace_period(token: AztecAddress, token_bridge_address: AztecAddress, l1_chain_id: Field, l1_recipient: EthAddress, portal: EthAddress) {

        let note = _get_note(self.context, self.storage.twitter_tls_note.get_storage_slot());

        let (amount_val, from_claimable_val, _) = unpack_data(note.data);

        let l1_recip_hash = Poseidon2::hash([l1_recipient.to_field()], 1);

        assert(l1_recip_hash == note.sender_hash, "not the correct l1 recipient");

        // Grace period: now < from_claimable
        privately_check_timestamp(Comparator.LT, from_claimable_val, self.context);

        let token_bridge = TokenBridge::at(token_bridge_address);

        token_bridge.exit_to_l1_private(token, portal, l1_chain_id, l1_recipient, amount_val, 0).call(
            self.context,
        );
    }

   #[external("private")]
    #[noinitcheck]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {

        // Reconstruct the expected inner hash to ensure only burn_private
        // calls from the token bridge are authorized.
        // let data = self.storage.send_to_email_note.get_note().data;
        // let (amount, _, _) = unpack_data(data);

        // TODO: kill the note here


        // let args_hash = hash_args([self.address.to_field(), amount.to_field(), 0.to_field()]);

        // let expected = compute_inner_authwit_hash(
        //     [TOKEN_BRIDGE_ADDRESS.to_field(), BURN_SELECTOR.to_field(), args_hash],
        // );

        // assert(expected == inner_hash, "only burn_private from bridge allowed");

        let actions = AccountActions::init(self.context, is_valid_impl);
        actions.verify_private_authwit(inner_hash)
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
        let pub_keys = get_public_keys(context.this_address());
        let pub_key = std::embedded_curve_ops::EmbeddedCurvePoint {
            x: pub_keys.ivpk_m.inner.x,
            y: pub_keys.ivpk_m.inner.y,
            is_infinite: false,
        };
        // Safety: The witness is only used as a "magical value" that makes the signature verification below pass.
        // Hence it's safe.
        let witness: [Field; 64] = unsafe { get_auth_witness(outer_hash) };
        let mut signature: [u8; 64] = [0; 64];
        for i in 0..64 {
            signature[i] = witness[i] as u8;
        }
        schnorr::verify_signature(pub_key, signature, outer_hash.to_be_bytes::<32>())
    }
}
