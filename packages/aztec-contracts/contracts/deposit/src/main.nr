use dep::aztec::macros::aztec;

#[aztec]
contract Deposit {
    use dep::aztec::prelude::{AztecAddress};
    use dep::token::Token;

    use dep::aztec::macros::{
        functions::{initializer, private},
    };

    // Constructs the contract.
    #[private]
    #[initializer]
    fn constructor() {}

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
