

use dep::aztec::macros::aztec;

/// Fee Payment Contract (FPC) allows users to pay for the transaction fee with an arbitrary asset. Supports private
/// and public fee payment flows.
///
/// ***Note:***
/// Accepted asset funds sent by the users to this contract stay in this contract and later on can
/// be pulled by the admin using the `pull_funds` function.

//how to make this safe?

//essentially fee juice is non transferrable

//so the issue will be making sure only authorised people can use it. 




#[aztec]
contract FPC_no_token {
    use dep::aztec::{
        macros::{functions::{initializer, internal, private, public}, storage::storage},
        protocol_types::{abis::function_selector::FunctionSelector, address::AztecAddress},
        state_vars::PublicImmutable,
    };
    use dep::token::Token;

    #[storage]
    struct Storage<Context> {
        admin: PublicImmutable<AztecAddress, Context>,
    }

    /// Initializes the contract with an accepted asset (AA) and an admin (address that can pull accumulated AA funds
    /// from this contract).
    #[public]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        storage.admin.initialize( admin );
    }
 
    #[private]
    fn fee_entrypoint_private(max_fee: Field, nonce: Field) {
        //keeping the input arguments even though they dont do anything works
        context.set_as_fee_payer();
    }


    #[private]
    fn fee_entrypoint_public(max_fee: Field, nonce: Field) {
        context.set_as_fee_payer();
    }


    #[private]
    fn get_accepted_asset() -> AztecAddress {
        storage.admin.read()
    }
}
