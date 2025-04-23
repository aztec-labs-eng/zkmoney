//utils for the escrow contract without the email proof

use crate::EscrowForSTS;
use crate::notes::{AddressNote::AddressNote, STSNote::STSNote};
use dep::token::Token;
use aztec::{
    oracle::{
        execution::{get_block_number, get_contract_address},
        random::random,
        storage::storage_read,
    },
    prelude::AztecAddress,
    protocol_types::storage::map::derive_storage_slot_in_map,
    test::helpers::{cheatcodes, test_environment::TestEnvironment},
};
use std::test::OracleMock;
use dep::std::println;
use dep::aztec::note::note_viewer_options::NoteViewerOptions;

pub unconstrained fn deploy_escrow() -> (&mut TestEnvironment, AztecAddress, AztecAddress, AztecAddress, AztecAddress) {
  let mut env = TestEnvironment::new();
  let escrow_admin = env.create_account(1);
  let sender = env.create_account(2);
  let receiver = env.create_account(3);

  env.impersonate(escrow_admin);
  let initializer_call_interface = EscrowForSTS::interface().constructor();
  let escrow_contract = env.deploy_self("EscrowForSTS").with_private_initializer(initializer_call_interface);
  let escrow_address = escrow_contract.to_address();

  env.advance_block_by(1);

  (&mut env, escrow_address, escrow_admin, sender, receiver)
}

pub unconstrained fn deploy_token(env: &mut TestEnvironment) -> (AztecAddress, AztecAddress) {

  let token_admin = env.create_account(4);
  env.impersonate(token_admin);
  
  let token_initializer_call_interface = Token::interface().constructor(
      token_admin,
      "TestToken0000000000000000000000",
      "TT00000000000000000000000000000",
      18,
    );
  let token_contract = env.deploy_self("Token").with_public_void_initializer(token_initializer_call_interface);
  let token_address = token_contract.to_address();
  
  env.advance_block_by(1);

  (token_address, token_admin)
}

pub unconstrained fn setup_and_mint_amount_to_private(
    env: &mut TestEnvironment,
    mint_amount: u128,
    token_contract_address: AztecAddress,
    token_admin: AztecAddress,
    recipient: AztecAddress,
) -> (u128) {
    // Mint some tokens
    mint_to_private(env, token_contract_address, token_admin, recipient, mint_amount);
    
    (mint_amount)
}

pub unconstrained fn setup_and_mint_to_private(
    env: &mut TestEnvironment,
    token_contract_address: AztecAddress,
    token_admin: AztecAddress,
    recipient: AztecAddress,
) -> (u128) {
    let mint_amount = 10000 as u128;
    setup_and_mint_amount_to_private(env, mint_amount, token_contract_address, token_admin, recipient);

    (mint_amount)
}

pub unconstrained fn mint_to_private(
    env: &mut TestEnvironment,
    token_contract_address: AztecAddress,
    minter: AztecAddress,
    recipient: AztecAddress, 
    amount: u128,
) {
    // Generate randomness for the note
    let note_randomness = random();
    let _ = OracleMock::mock("getRandomField").returns(note_randomness);

    // Impersonate the minter (token admin) to call mint_to_private
    env.impersonate(minter);
    
    // Save current contract address
    let current_contract_address = get_contract_address();
    
    // Set the token contract as the current contract - critical for correct note generation
    cheatcodes::set_contract_address(token_contract_address);
    
    // When minting to private, the first param is typically the 'from' for computing tags
    // The second parameter is the actual recipient of the tokens
    Token::at(token_contract_address).mint_to_private(recipient, recipient, amount).call(
        &mut env.private(),
    );
    
    // Restore the original contract address
    cheatcodes::set_contract_address(current_contract_address);
    
    env.advance_block_by(1);
}

pub unconstrained fn check_private_balance(
    token_contract_address: AztecAddress,
    address: AztecAddress,
    address_amount: u128,
) {
    let current_contract_address = get_contract_address();
    cheatcodes::set_contract_address(token_contract_address);
    // Direct call to unconstrained
    let balance_of_private = Token::balance_of_private(address);
    assert(balance_of_private == address_amount, "Private balance is not correct");
    cheatcodes::set_contract_address(current_contract_address);
}
// docs:end:txe_test_call_unconstrained

pub unconstrained fn get_private_balance(
    token_contract_address: AztecAddress,
    address: AztecAddress,
) -> u128 {
    let current_contract_address = get_contract_address();
    cheatcodes::set_contract_address(token_contract_address);
    // Direct call to unconstrained
    let amt = Token::balance_of_private(address);
    cheatcodes::set_contract_address(current_contract_address);
    amt
}


