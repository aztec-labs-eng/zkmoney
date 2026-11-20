//! A payer escrows from a DoublerBet one-time account, unchanged: the flip keeps Doubler's `play` and payout approval.
use crate::FlipRequest;
use super::flips::{AMOUNT, bet_time, first_landing, flip, balance, Setup, setup};
use aztec::{
    authwit::auth::compute_inner_authwit_hash,
    hash::hash_args,
    protocol::{address::AztecAddress, traits::ToField},
    test::helpers::test_environment::{CallPrivateOptions, DeployOptions, ExecuteUtilityOptions},
};
use doubler_bet::DoublerBet::{self, Hint, PAYOUT, PLAY, STAKE, TRANSFER_META_LEN};
use doubler_contract::{Doubler, test::vectors::BEACONS};
use mock_oxide_token::MockOxideToken;
use oxide_token_contract::OxideToken;

global META: [Field; TRANSFER_META_LEN] = [0; TRANSFER_META_LEN];

/// The payer's bet account for the flip, holding the escrow, as the payer's funding transfer leaves it.
unconstrained fn bet_account(mut s: Setup) -> AztecAddress {
    let terms = DoublerBet::Terms {
        owner: s.payer,
        game: s.flip,
        token: s.token,
        pot: 2 * AMOUNT,
        heads: false,
        blinding: 0xb11d,
    };
    let bet = s
        .env
        .deploy_opts(
            DeployOptions::new().with_secret(0xbe7).with_immutables_hash(DoublerBet::terms_hash(terms)),
            "@doubler_bet/DoublerBet",
        )
        .without_initializer();
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(bet), DoublerBet::at(bet).store_terms(terms));
    s.env.call_private(s.payer, MockOxideToken::at(s.token).mint(bet, 2 * AMOUNT));
    bet
}

unconstrained fn hint(s: Setup, bet: AztecAddress, inner_hash: Field, kind: u8, caller: AztecAddress, amount: u128, nonce: Field, transfer_nonce: Field) {
    let h = Hint { kind, caller, amount, meta: META, nonce, transfer_nonce };
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(bet), DoublerBet::at(bet).store_hint(inner_hash, h));
}

/// The relayer escrows from the bet account with the hints the wallet stores, for the flip BEACONS[i] decides.
unconstrained fn play_from(s: Setup, bet: AztecAddress, i: u32) -> u32 {
    let call = FlipRequest::at(s.flip).play(bet, 2 * AMOUNT, false, 2, 1);
    hint(s, bet, compute_inner_authwit_hash([s.relayer.to_field(), call.selector.to_field(), hash_args(call.args)]), PLAY, s.relayer, 0, 1, 2);
    let stake = OxideToken::at(s.token).transfer(bet, s.flip, 2 * AMOUNT, META, 2);
    hint(s, bet, compute_inner_authwit_hash([s.flip.to_field(), stake.selector.to_field(), hash_args(stake.args)]), STAKE, s.flip, 2 * AMOUNT, 2, 0);
    s.env.set_next_block_timestamp(bet_time(s, i));
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.flip, bet]), call);
    s.env.last_block_number()
}

unconstrained fn settle_to(s: Setup, bet: AztecAddress, bet_block: u32, i: u32, to: AztecAddress, nonce: Field) {
    let b = BEACONS[i];
    s.env.call_private_opts(
        s.relayer,
        CallPrivateOptions::new().with_additional_scopes([s.flip, bet]),
        FlipRequest::at(s.flip).settle(bet_block, b.round, b.sig_x, b.sig_y, b.c, b.c_inv, b.s_idx, to, nonce),
    );
}

#[test]
unconstrained fn a_bet_account_escrows_without_a_signature() {
    let s = setup();
    let bet = bet_account(s);
    let _ = play_from(s, bet, 0);
    assert_eq(balance(s, bet), 0);
    assert_eq(flip(s).payer, bet);
    assert_eq(balance(s, s.flip), 2 * AMOUNT);
}

/// Tails refunds straight to the payer's main account when the bet account approved it.
#[test]
unconstrained fn tails_refunds_the_payer_directly() {
    let s = setup();
    let bet = bet_account(s);
    let i = first_landing(false);
    let bet_block = play_from(s, bet, i);
    hint(s, bet, Doubler::payout_inner_hash(s.payer, 7), PAYOUT, s.flip, 0, 7, 0);
    settle_to(s, bet, bet_block, i, s.payer, 7);
    assert_eq(balance(s, s.payer), 1000 + 2 * AMOUNT);
    assert_eq(balance(s, bet), 0);
    assert_eq(flip(s).outcome, FlipRequest::TAILS);
}

/// Without the approval, tails refunds the bet account, which the payer's wallet sweeps home.
#[test]
unconstrained fn tails_refunds_the_bet_account_by_default() {
    let s = setup();
    let bet = bet_account(s);
    let i = first_landing(false);
    let bet_block = play_from(s, bet, i);
    settle_to(s, bet, bet_block, i, AztecAddress::zero(), 0);
    assert_eq(balance(s, bet), 2 * AMOUNT);
}

/// Heads pays the requester whatever the settler asks for.
#[test]
unconstrained fn heads_ignores_the_payout_approval() {
    let s = setup();
    let bet = bet_account(s);
    let i = first_landing(true);
    let bet_block = play_from(s, bet, i);
    hint(s, bet, Doubler::payout_inner_hash(s.payer, 7), PAYOUT, s.flip, 0, 7, 0);
    settle_to(s, bet, bet_block, i, s.payer, 7);
    assert_eq(balance(s, s.requester), 2 * AMOUNT);
    assert_eq(balance(s, s.payer), 1000);
}

/// A refund goes nowhere but home: a settler cannot redirect it.
#[test(should_fail_with = "not this bet's call")]
unconstrained fn a_refund_pays_nobody_but_the_payer() {
    let s = setup();
    let bet = bet_account(s);
    let i = first_landing(false);
    let bet_block = play_from(s, bet, i);
    hint(s, bet, Doubler::payout_inner_hash(s.relayer, 7), PAYOUT, s.flip, 0, 7, 0);
    settle_to(s, bet, bet_block, i, s.relayer, 7);
}
