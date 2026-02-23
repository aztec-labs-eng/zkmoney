// VERSION=2.0.3 aztec-nargo compile
// rm codegenCache.json && VERSION=2.0.3 aztec codegen ./ -o ../../src/artifacts
use dep::aztec::macros::aztec;

// TODO: Porco
// should we add unconstrained is_claimable() and is_refundable() functions?
// which would help reduce time wasted in sending txs which will revert

#[aztec]
contract SendToEmail {
    use dep::aztec::{
        macros::{
            functions::{external, initializer},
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
    use dep::paylink_note::{
        PaylinkNote, pack_data, unpack_data, _get_note, execute_refund_deposit, execute_refund_grace_period,
    };
    use dep::email_registry::EmailRegistry;
    use dep::jwt::{
        verifyJwt::{JWTInput, verify_jwt},
    };

    use router::utils::privately_check_timestamp; // used in claim
    use dep::poseidon::poseidon2::Poseidon2; // used in constructor


    // TODO: hardcode the email_registry_address

    /// This is the time in seconds the user has to wait before they can refund their payment.
    /// This is arbitrary for now
    global ALLOWED_TIME: u64 = 100000000; // TODO: should we set the user set this in the constructor?

    #[storage]
    struct Storage<Context> {
        /// Single private immutable note that stores the email hash, amount, token, sender, registry address, and owner.
        send_to_email_note: SinglePrivateImmutable<PaylinkNote, Context>,
    }

    /// Constructor for the SendToEmail contract
    ///
    /// @param amount - The amount of the deposit
    /// @param emailhash - The email hash of the email being committed to
    /// @param token - The token address being used for the deposit
    /// @param email_registry_address - The address of the email registry, this is used to verify the email in the JWT
    ///
    #[external("private")]
    #[initializer]
    fn constructor(
        amount: u128,
        emailhash: Field,
        token: AztecAddress, // TODO: These two will be hardcoded in the future
        email_registry_address: AztecAddress,
        from_claimable: u64,
        until_claimable: u64,
    ) {
        // The sender of the transaction
        let sender = self.msg_sender().unwrap();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);

        // assert(from_claimable < until_claimable, "invalid claim window ordering");
        // let difference = until_claimable - from_claimable;
        // assert(difference <= ALLOWED_TIME, "claim window too long"); // TODO: ignore this for testing

        // TODO: ignore this for testing
        // privately_check_timestamp(
        //     Comparator.LTE,
        //     from_claimable,
        //     self.context,
        // );
        // privately_check_timestamp(
        //     Comparator.GTE,
        //     until_claimable,
        //     self.context,
        // );

        let data = pack_data(amount, from_claimable, until_claimable);

        // Create the note with the emailhash and the amount that the user will deposit.
        let send_to_email_note = PaylinkNote {
            hash: emailhash,
            sender_hash,
            data,
        };

        // Emit the note
        self.storage.send_to_email_note.initialize(send_to_email_note).deliver(
            MessageDelivery.UNCONSTRAINED_OFFCHAIN, // This is just offchain in the new version
        );

        //5. transfer the tokens to the account escrow
        Token::at(token).transfer_private_to_private(sender, self.address, amount, 0).call(self.context);
    }

    /// Claim the deposit
    ///
    /// @param jwt - The JWT input containing the email hash, email, and JWT ID
    ///
    /// Once the user has clicked on the paylink, they will have access to this contract, once they can verify they are the
    /// owner of the email that has been committed to, they can claim the deposit.


    // TESTING, including the token and email_registry_Address, this is to test the reduction in the size of the ciphertext
    #[external("private")]
    fn claim(jwt: JWTInput, token: AztecAddress, email_registry_address: AztecAddress) {

        let sender = self.msg_sender().unwrap();

        // 2. Verify the JWT
        let claims = verify_jwt(jwt, sender);

        // This acts as the note getter, not using the lib function so we can destory the note later.
        let note = _get_note(self.context, self.storage.send_to_email_note.get_storage_slot());

        // let token = Token::at(note.token);
        let token = Token::at(token);

        // Extract original values
        let (amount_val, from_claimable_val, _) = unpack_data(note.data);

        // Enforce claim window: now >= from_claimable
        privately_check_timestamp(Comparator.GTE, from_claimable_val, self.context);

        assert(note.hash == claims.pre_email_hash, "Incorrect Email to Claim Payment");

        // Transfer tokens to the sender
        token.transfer_private_to_private(self.address, sender, amount_val, 0).call(
            self.context,
        );

        //enqueue a public check on the aud and jwk_id
        let email_registry = EmailRegistry::at(email_registry_address);

        email_registry.assert_is_aud_and_jwk_id_allowed(claims.jwk_id, claims.aud_hash).enqueue_incognito(self.context);
    }

    // Refund the deposit after the claim window has closed (now > until_claimable)
    #[external("private")]
    fn refund_deposit(token: AztecAddress) {
        let sender = self.msg_sender().unwrap();
        let storage_slot = self.storage.send_to_email_note.get_storage_slot();
        execute_refund_deposit(sender, self.address, storage_slot, token, self.context);
    }

    // Refund the deposit during the grace period, before the claim window opens (now < from_claimable)
    #[external("private")]
    fn refund_grace_period(token: AztecAddress) {
        let sender = self.msg_sender().unwrap();
        let storage_slot = self.storage.send_to_email_note.get_storage_slot();
        execute_refund_grace_period(sender, self.address, storage_slot, token, self.context);
    }
}
