// //this will be the happy path test for the escrow contract

// use crate::{test::utils::{deploy_escrow, deploy_token, setup_and_mint_amount_to_private, check_private_balance, get_private_balance}};
// use crate::EscrowForSTS;
// use crate::notes::{AddressNote::AddressNote, STSNote::STSNote};
// use dep::token::Token;
// use aztec::{
//     oracle::{
//         execution::{get_block_number, get_contract_address},
//         random::random,
//         storage::storage_read,
//     },
//     prelude::AztecAddress,
//     protocol_types::storage::map::derive_storage_slot_in_map,
//     test::helpers::{cheatcodes, test_environment::TestEnvironment},
// };
// use std::test::OracleMock;
// use dep::std::println;
// use dep::aztec::note::note_viewer_options::NoteViewerOptions;


// #[test]
// unconstrained fn happy_path() {
//   // 1. First deploy the escrow contract and get accounts
//   let (env, escrow_address, escrow_admin, sender, receiver) = deploy_escrow();

//   println(f"escrow_address: {escrow_address}");
//   println(f"escrow_admin: {escrow_admin}");
//   println(f"sender: {sender}");
//   println(f"receiver: {receiver}");

//   // 2. Deploy the token contract
//   let (token_contract_address, token_admin) = deploy_token(env);
//   println(f"token_contract_address: {token_contract_address}");
//   println(f"token_admin: {token_admin}");

//   // 3. Mint tokens to the admin - use a simpler approach based directly on token tests
//   let mint_amount = 1000000 as u128;

//   //will not use the helpers
//   //mint tokens to the admin

//   let note_randomness = random();
//   let _ = OracleMock::mock("getRandomField").returns(note_randomness);
  
//   env.impersonate(token_admin);
//   let is_minter = Token::at(token_contract_address).is_minter(token_admin).view(&mut env.public());
//   println(f"is_minter: {is_minter}");
//   if (!is_minter) {
//     // If not a minter (which should be unlikely if token contract is initialized correctly)
//     Token::at(token_contract_address).set_minter(token_admin, true).call(&mut env.public());
//   }
//   // let current_contract_address = get_contract_address();

//   // cheatcodes::set_contract_address(token_contract_address);

//   env.impersonate(token_admin);
//   Token::at(token_contract_address).mint_to_private(token_admin, token_admin, mint_amount).call(
//     &mut env.private());

//   env.advance_block_by(1);

//   let transfer_amount = 100;
//   Token::at(token_contract_address).transfer_to_public(token_admin, token_admin, transfer_amount, 0).call(&mut env.private());

//   env.advance_block_by(1);
//   //get the balance
//   let balance_admin = Token::at(token_contract_address).balance_of_public(token_admin).view(&mut env.public());
//   println(f"balance_admin: {balance_admin}");
//   assert(balance_admin == transfer_amount, "Admin did not receive the minted tokens");

//   env.advance_block_by(1);

//   //lets just test the escrow with the token admin
//   let amount = 10;
//   let emailhash = 0x0000000000000000000000000000000000000000000000000000000000000001;

//   env.impersonate(token_admin);
//   EscrowForSTS::at(escrow_address).deposit(amount, emailhash, token_contract_address).call(&mut env.private());





// }