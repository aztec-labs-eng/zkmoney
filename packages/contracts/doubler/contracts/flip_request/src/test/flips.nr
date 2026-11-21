use crate::{FlipRequest, notes::{Flip, Terms}};
use aztec::{
    protocol::{address::AztecAddress, traits::FromField},
    test::helpers::{
        authwit::add_private_authwit_from_call,
        test_environment::{CallPrivateOptions, DeployOptions, ExecuteUtilityOptions, TestEnvironment},
    },
};
use doubler_contract::test::vectors::{Beacon, BEACONS, FIRST_ROUND, ROUND_SPACING};
use drand_settle::heads_from_signature;
use mock_oxide_token::MockOxideToken;
use oxide_token_contract::OxideToken;

pub global AMOUNT: u128 = 20;
pub global PAYER_FUNDS: u128 = 1000;
pub global SETTLE_DELAY: u64 = 81;
pub global PERIOD: u64 = 3;
global FLIP_SECRET: Field = 0xf11b;
global META_LEN: u32 = OxideToken::TRANSFER_META_LEN;

pub struct Setup {
    pub env: TestEnvironment,
    pub flip: AztecAddress,
    pub token: AztecAddress,
    pub requester: AztecAddress,
    pub payer: AztecAddress,
    pub relayer: AztecAddress,
    pub terms: Terms,
    pub first_bet_time: u64,
}

/// A token, a funded payer, and the never-deployed flip of a request for AMOUNT, at the address its terms give. The
/// drand clock is shifted so an escrow in a block stamped first_bet_time + i * ROUND_SPACING * PERIOD targets
/// BEACONS[i]. Nobody has opened the flip yet.
pub unconstrained fn unopened() -> Setup {
    let mut env = TestEnvironment::new();
    let requester = env.create_contract_account();
    let payer = env.create_contract_account();
    let relayer = env.create_light_account();
    let token = env.deploy("@mock_oxide_token/MockOxideToken").without_initializer();
    env.call_private(payer, MockOxideToken::at(token).mint(payer, PAYER_FUNDS));

    let first_bet_time = env.last_block_timestamp() + 1000;
    let genesis = first_bet_time + SETTLE_DELAY - (FIRST_ROUND - 1) * PERIOD;
    let terms = Terms { requester, token, amount: AMOUNT, drand_genesis: genesis, settle_delay: SETTLE_DELAY };
    let flip = env
        .deploy_opts(
            DeployOptions::new().with_secret(FLIP_SECRET).with_immutables_hash(FlipRequest::terms_hash(terms)),
            "FlipRequest",
        )
        .without_initializer();
    Setup { env, flip, token, requester, payer, relayer, terms, first_bet_time }
}

/// The requester opts the request in.
pub unconstrained fn setup() -> Setup {
    let s = unopened();
    open_as(s, s.requester, s.terms);
    s
}

pub unconstrained fn open_as(s: Setup, caller: AztecAddress, terms: Terms) {
    s.env.call_private_opts(
        caller,
        CallPrivateOptions::new().with_additional_scopes([s.flip]),
        FlipRequest::at(s.flip).open(
            terms.requester,
            terms.token,
            terms.amount,
            terms.drand_genesis,
            terms.settle_delay,
            0,
        ),
    );
}

pub unconstrained fn bet_time(s: Setup, i: u32) -> u64 {
    s.first_bet_time + (i as u64) * ROUND_SPACING * PERIOD
}

/// The first beacon that lands heads, or tails.
pub unconstrained fn first_landing(heads: bool) -> u32 {
    let mut found = BEACONS.len();
    for i in 0..BEACONS.len() {
        if (found == BEACONS.len()) & (heads_from_signature(BEACONS[i].sig_x, BEACONS[i].sig_y) == heads) {
            found = i;
        }
    }
    assert(found < BEACONS.len(), "no beacon lands that side");
    found
}

/// The payer escrows `stake` in a block stamped `at` and returns that block's number.
pub unconstrained fn play_opts(s: Setup, stake: u128, heads: bool, nonce: Field, at: u64) -> u32 {
    let transfer = OxideToken::at(s.token).transfer(s.payer, s.flip, stake, [0; META_LEN], nonce);
    add_private_authwit_from_call(s.env, s.payer, s.flip, transfer);
    s.env.set_next_block_timestamp(at);
    s.env.call_private_opts(
        s.payer,
        CallPrivateOptions::new().with_additional_scopes([s.flip]),
        FlipRequest::at(s.flip).play(s.payer, stake, heads, nonce, 0),
    );
    s.env.last_block_number()
}

/// The payer escrows twice the amount for the flip BEACONS[i] decides.
pub unconstrained fn play(s: Setup, i: u32) -> u32 {
    play_opts(s, 2 * AMOUNT, false, 1, bet_time(s, i))
}

pub unconstrained fn settle(s: Setup, bet_block: u32, b: Beacon) {
    s.env.call_private_opts(
        s.relayer,
        CallPrivateOptions::new().with_additional_scopes([s.flip]),
        FlipRequest::at(s.flip).settle(bet_block, b.round, b.sig_x, b.sig_y, b.c, b.c_inv, b.s_idx, AztecAddress::zero(), 0),
    );
}

pub unconstrained fn flip(s: Setup) -> Flip {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.flip), FlipRequest::at(s.flip).get_flip())
}

pub unconstrained fn balance(s: Setup, owner: AztecAddress) -> u128 {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(owner), MockOxideToken::at(s.token).balance_of(owner))
}

#[test]
unconstrained fn opening_records_the_terms() {
    let s = setup();
    let terms = s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.flip), FlipRequest::at(s.flip).get_terms());
    assert_eq(terms, s.terms);
    let f = flip(s);
    assert_eq(f.outcome, FlipRequest::OPEN);
    assert_eq(f.stake, 0);
    assert_eq(balance(s, s.flip), 0);
}

#[test(should_fail)]
unconstrained fn a_request_opens_once() {
    let s = setup();
    open_as(s, s.requester, s.terms);
}

/// The opt-in is the requester's: a payer cannot open the flip for them.
#[test(should_fail)]
unconstrained fn only_the_requester_opts_in() {
    let s = unopened();
    open_as(s, s.payer, s.terms);
}

/// Terms the address does not commit to do not open it: a payer cannot shrink the amount, or move the payout.
#[test(should_fail_with = "terms do not match")]
unconstrained fn the_address_fixes_the_terms() {
    let s = unopened();
    let mut other = s.terms;
    other.amount = AMOUNT / 2;
    open_as(s, s.requester, other);
}

#[test(should_fail_with = "terms do not match")]
unconstrained fn the_address_fixes_the_requester() {
    let s = unopened();
    let mut other = s.terms;
    other.requester = s.payer;
    open_as(s, s.payer, other);
}

/// A request that did not opt in has no flip to play.
#[test(should_fail)]
unconstrained fn a_request_that_did_not_opt_in_does_not_flip() {
    let s = unopened();
    let _ = play(s, 0);
}

#[test]
unconstrained fn heads_pays_the_requester_twice() {
    let s = setup();
    let i = first_landing(true);
    let bet_block = play(s, i);
    let pending = flip(s);
    assert_eq(pending.outcome, FlipRequest::PENDING);
    assert_eq(pending.stake, 2 * AMOUNT);
    assert_eq(pending.payer, s.payer);
    assert_eq(balance(s, s.payer), PAYER_FUNDS - 2 * AMOUNT);
    assert_eq(balance(s, s.flip), 2 * AMOUNT);

    settle(s, bet_block, BEACONS[i]);
    assert_eq(flip(s).outcome, FlipRequest::HEADS);
    assert_eq(balance(s, s.requester), 2 * AMOUNT);
    assert_eq(balance(s, s.payer), PAYER_FUNDS - 2 * AMOUNT);
    assert_eq(balance(s, s.flip), 0);
}

#[test]
unconstrained fn tails_refunds_the_payer() {
    let s = setup();
    let i = first_landing(false);
    let bet_block = play(s, i);
    settle(s, bet_block, BEACONS[i]);
    let f = flip(s);
    assert_eq(f.outcome, FlipRequest::TAILS);
    assert_eq(f.stake, 2 * AMOUNT);
    assert_eq(balance(s, s.payer), PAYER_FUNDS);
    assert_eq(balance(s, s.requester), 0);
    assert_eq(balance(s, s.flip), 0);
}

#[test(should_fail_with = "stake must be twice the request")]
unconstrained fn the_escrow_is_twice_the_request() {
    let s = setup();
    let _ = play_opts(s, AMOUNT, false, 1, bet_time(s, 0));
}

#[test(should_fail_with = "the payer takes tails")]
unconstrained fn the_payer_takes_tails() {
    let s = setup();
    let _ = play_opts(s, 2 * AMOUNT, true, 1, bet_time(s, 0));
}

/// Nobody escrows a payer's funds without the payer's authorization.
#[test(should_fail)]
unconstrained fn play_needs_the_payers_authorization() {
    let s = setup();
    let transfer = OxideToken::at(s.token).transfer(s.payer, s.flip, 2 * AMOUNT, [0; META_LEN], 1);
    add_private_authwit_from_call(s.env, s.payer, s.flip, transfer);
    s.env.call_private_opts(
        s.relayer,
        CallPrivateOptions::new().with_additional_scopes([s.flip]),
        FlipRequest::at(s.flip).play(s.payer, 2 * AMOUNT, false, 1, 0),
    );
}

#[test(should_fail_with = "already flipped")]
unconstrained fn a_second_flip_waits_for_nothing() {
    let s = setup();
    let _ = play(s, 0);
    let _ = play_opts(s, 2 * AMOUNT, false, 2, bet_time(s, 0) + 10);
}

/// A settled request takes no second flip.
#[test(should_fail_with = "already flipped")]
unconstrained fn a_settled_request_flips_no_more() {
    let s = setup();
    let bet_block = play(s, 0);
    settle(s, bet_block, BEACONS[0]);
    let _ = play_opts(s, 2 * AMOUNT, false, 2, bet_time(s, 1));
}

#[test(should_fail_with = "no flip pending")]
unconstrained fn settle_needs_a_flip() {
    let s = setup();
    settle(s, s.env.last_block_number(), BEACONS[0]);
}

#[test(should_fail_with = "no flip pending")]
unconstrained fn a_flip_settles_once() {
    let s = setup();
    let bet_block = play(s, 0);
    settle(s, bet_block, BEACONS[0]);
    settle(s, bet_block, BEACONS[0]);
}

/// Before its round is out, a settler holds only earlier rounds' signatures, and none of them settles it.
#[test(should_fail_with = "wrong drand round")]
unconstrained fn settle_waits_for_the_round() {
    let s = setup();
    let bet_block = play(s, 1);
    settle(s, bet_block, BEACONS[0]);
}

#[test(should_fail)]
unconstrained fn settle_rejects_a_forged_signature() {
    let s = setup();
    let bet_block = play(s, 0);
    let mut forged = BEACONS[1];
    forged.round = BEACONS[0].round;
    settle(s, bet_block, forged);
}

/// A later block also holds the escrow's nullifier in its tree but did not insert it. Claiming it would let the
/// settler pick a later round.
#[test(should_fail_with = "bet landed before that block")]
unconstrained fn settle_rejects_a_later_bet_block() {
    let s = setup();
    let bet_block = play(s, 0);
    s.env.mine_block();
    settle(s, bet_block + 1, BEACONS[0]);
}

#[test(should_fail_with = "bet landed after that block")]
unconstrained fn settle_rejects_an_earlier_bet_block() {
    let s = setup();
    let bet_block = play(s, 0);
    settle(s, bet_block - 1, BEACONS[0]);
}

/// A flip settles the same way long after its escrow, against a much later anchor.
#[test]
unconstrained fn a_late_settle_pays_the_same() {
    let s = setup();
    let i = first_landing(true);
    let bet_block = play(s, i);
    for _ in 0..20 {
        s.env.mine_block();
    }
    settle(s, bet_block, BEACONS[i]);
    assert_eq(balance(s, s.requester), 2 * AMOUNT);
}

/// Pins the terms hash the SDK computes: sdk/test/services/flipRequest/flipRequestTerms.test.ts holds the same value.
#[test]
unconstrained fn terms_hash_vector() {
    let terms = Terms {
        requester: AztecAddress::from_field(1),
        token: AztecAddress::from_field(2),
        amount: 20000000,
        drand_genesis: 1727521075,
        settle_delay: 3,
    };
    // The SDK's flipTermsHash pins the same vector: the address a request derives off chain is the contract's.
    assert_eq(
        FlipRequest::terms_hash(terms),
        0x1ecf6e57925df12872add66ae249219d22771584667659cd502470c524b9085d,
    );
}
