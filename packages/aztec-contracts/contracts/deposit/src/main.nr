use dep::aztec::macros::aztec;

#[aztec]
contract Deposit {
    use dep::aztec::prelude::{AztecAddress};
    use dep::token::Token;

    use dep::aztec::macros::{
        functions::{initializer, private, public, internal},
    };

    use dep::aztec::oracle::debug_log::{debug_log, debug_log_format};

    // Constructs the contract.
    #[private]
    #[initializer]
    fn constructor() {
        Deposit::at(context.this_address())._enable_authenticator(AztecAddress::zero()).enqueue(&mut context);
    }

    #[public]
    #[internal]
    fn _pub_call(to: AztecAddress) {
        debug_log("pub_call...");
    }

    #[public]
    #[internal]
    fn _enable_authenticator(authenticator: AztecAddress) {
        debug_log("[KernelAccount] _enable_authenticator...");
        // storage.authenticator_enabled.at(authenticator).schedule_value_change(true);
        debug_log("[KernelAccount] _enable_authenticator done");
    }


    #[private]
    fn deposit_private(
        from: AztecAddress,
        amount: U128,
        nonce: Field,
        asset: AztecAddress,
    ) {
        Token::at(asset).transfer_in_private(from, context.this_address(), amount, nonce).call(&mut context);
    }
}
