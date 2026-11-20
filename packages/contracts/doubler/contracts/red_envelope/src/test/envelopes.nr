use crate::{config::{Config, State}, RedEnvelope};
use aztec::{
    authwit::auth::compute_inner_authwit_hash,
    hash::hash_args,
    protocol::{address::AztecAddress, traits::{FromField, ToField}},
    test::helpers::{
        authwit::add_private_authwit_from_call,
        test_environment::{CallPrivateOptions, DeployOptions, ExecuteUtilityOptions, TestEnvironment},
    },
};
use doubler_bet::DoublerBet::{self, Hint, PAYOUT, SWEEP, Terms, terms_hash};
use doubler_contract::{Doubler, test::vectors::{Beacon, BEACONS, FIRST_ROUND, ROUND_SPACING}};
use mock_oxide_token::MockOxideToken;
use oxide_token_contract::OxideToken;

global UNIT: u128 = 1;
global TOTAL: u128 = 10000;
global SHARES: u32 = 3;
global SENDER_FUNDS: u128 = 50000;
global SETTLE_DELAY: u64 = 81;
global PERIOD: u64 = 3;
global REFUND_GRACE: u64 = 600;
global ENVELOPE_SECRET: Field = 0xe1e7;
global META_LEN: u32 = OxideToken::TRANSFER_META_LEN;
global META: [Field; META_LEN] = [0; META_LEN];
global NONE: u32 = 4;

/// A claimer: its account, and the one-time claim address its share is paid to.
pub struct Claimer {
    account: AztecAddress,
    address: AztecAddress,
}

pub struct Setup {
    env: TestEnvironment,
    envelope: AztecAddress,
    token: AztecAddress,
    sender: AztecAddress,
    relayer: AztecAddress,
    claimers: [Claimer; 3],
    /// A claim in a block stamped first_claim_time - 2, - 1 or + 0 targets BEACONS[0]; each ROUND_SPACING rounds later,
    /// the next beacon.
    first_claim_time: u64,
    expires_at: u64,
}

/// A token, a never-deployed envelope whose keys come from ENVELOPE_SECRET, and three claimers, each with a claim
/// address: a DoublerBet that owes everything to its account. Nothing is opened yet.
unconstrained fn deploy() -> Setup {
    let mut env = TestEnvironment::new();
    let sender = env.create_contract_account();
    let relayer = env.create_light_account();
    let token = env.deploy("@mock_oxide_token/MockOxideToken").without_initializer();
    let envelope = env.deploy_opts(DeployOptions::new().with_secret(ENVELOPE_SECRET), "RedEnvelope").without_initializer();
    env.call_private(sender, MockOxideToken::at(token).mint(sender, SENDER_FUNDS));
    let mut claimers = [Claimer { account: AztecAddress::zero(), address: AztecAddress::zero() }; 3];
    for i in 0..3 {
        let account = env.create_contract_account();
        let terms = Terms { owner: account, game: envelope, token, pot: 0, heads: false, blinding: 0xb11d + i as Field };
        let address = env
            .deploy_opts(
                DeployOptions::new().with_secret(0xc1a1 + i as Field).with_immutables_hash(terms_hash(terms)),
                "@doubler_bet/DoublerBet",
            )
            .without_initializer();
        env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(address), DoublerBet::at(address).store_terms(terms));
        claimers[i] = Claimer { account, address };
    }
    let first_claim_time = env.last_block_timestamp() + 1000;
    Setup { env, envelope, token, sender, relayer, claimers, first_claim_time, expires_at: first_claim_time + 100000 }
}

/// The drand clock, shifted so a claim stamped first_claim_time targets BEACONS[0].
unconstrained fn genesis(s: Setup) -> u64 {
    s.first_claim_time + SETTLE_DELAY - (FIRST_ROUND - 1) * PERIOD
}

unconstrained fn open_with(s: Setup, total: u128, shares: u32, unit: u128, expires_at: u64, nonce: Field) {
    let fund = OxideToken::at(s.token).transfer(s.sender, s.envelope, total, META, nonce);
    add_private_authwit_from_call(s.env, s.sender, s.envelope, fund);
    s.env.call_private_opts(
        s.sender,
        CallPrivateOptions::new().with_additional_scopes([s.envelope]),
        RedEnvelope::at(s.envelope).open(
            s.token,
            s.sender,
            total,
            shares,
            unit,
            expires_at,
            genesis(s),
            SETTLE_DELAY,
            [0x48656c6c6f, 0, 0],
            nonce,
        ),
    );
}

unconstrained fn setup_with(shares: u32) -> Setup {
    let s = deploy();
    open_with(s, TOTAL, shares, UNIT, s.expires_at, 1);
    s
}

unconstrained fn setup() -> Setup {
    setup_with(SHARES)
}

/// The time a claim in batch `batch` is stamped, `offset` seconds into its round's window of -2..0.
unconstrained fn claim_time(s: Setup, batch: u32, offset: u64) -> u64 {
    s.first_claim_time + (batch as u64) * ROUND_SPACING * PERIOD - 2 + offset
}

/// `c` claims in a block stamped `at`, and returns that block's number.
unconstrained fn claim_at(s: Setup, c: Claimer, at: u64) -> u32 {
    claim_to(s, c.account, c.address, at)
}

unconstrained fn claim_to(s: Setup, account: AztecAddress, address: AztecAddress, at: u64) -> u32 {
    s.env.set_next_block_timestamp(at);
    s.env.call_private_opts(
        account,
        CallPrivateOptions::new().with_additional_scopes([s.envelope]),
        RedEnvelope::at(s.envelope).claim(account, address),
    );
    s.env.last_block_number()
}

unconstrained fn settle_opts(
    s: Setup,
    recipients: [AztecAddress; 4],
    blocks: [u32; 4],
    b: Beacon,
    mine: u32,
    to: AztecAddress,
    payout_nonce: Field,
    scopes: [AztecAddress; 2],
) {
    s.env.call_private_opts(
        s.relayer,
        CallPrivateOptions::new().with_additional_scopes(scopes),
        RedEnvelope::at(s.envelope).settle(
            recipients,
            blocks,
            b.round,
            b.sig_x,
            b.sig_y,
            b.c,
            b.c_inv,
            b.s_idx,
            mine,
            to,
            payout_nonce,
        ),
    );
}

/// The relayer settles `recipients` with `b`, every share paid to its claim address.
unconstrained fn settle(s: Setup, recipients: [AztecAddress; 4], blocks: [u32; 4], b: Beacon) {
    settle_opts(s, recipients, blocks, b, NONE, AztecAddress::zero(), 0, [s.envelope, s.envelope]);
}

unconstrained fn state(s: Setup) -> State {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.envelope), RedEnvelope::at(s.envelope).get_state())
}

unconstrained fn config(s: Setup) -> Config {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(s.envelope), RedEnvelope::at(s.envelope).get_config())
}

unconstrained fn balance(s: Setup, owner: AztecAddress) -> u128 {
    s.env.execute_utility_opts(ExecuteUtilityOptions::new().with_from(owner), MockOxideToken::at(s.token).balance_of(owner))
}

/// Every token the envelope holds is what its shares have left.
unconstrained fn assert_books_balance(s: Setup) {
    assert_eq(balance(s, s.envelope), state(s).remaining);
}

/// The shares the contract's rules give `recipients`, in order, with `b`, from the state `before`.
unconstrained fn expected_shares(before: State, recipients: [AztecAddress; 4], b: Beacon) -> [u128; 4] {
    let mut remaining = before.remaining;
    let mut left = before.shares_left;
    let mut shares = [0; 4];
    for i in 0..4 {
        if !recipients[i].is_zero() & (left > 0) {
            let share = RedEnvelope::split(remaining, left, UNIT, RedEnvelope::claim_random(b.sig_x, b.sig_y, recipients[i]));
            shares[i] = share;
            remaining -= share;
            left -= 1;
        }
    }
    shares
}

unconstrained fn three(s: Setup) -> [AztecAddress; 4] {
    [s.claimers[0].address, s.claimers[1].address, s.claimers[2].address, AztecAddress::zero()]
}

/// The three claimers claim in order, all targeting batch `batch`'s beacon. Returns their blocks.
unconstrained fn claim_three(s: Setup, batch: u32) -> [u32; 4] {
    let mut blocks = [0; 4];
    for i in 0..3 {
        blocks[i] = claim_at(s, s.claimers[i], claim_time(s, batch, i as u64));
    }
    blocks
}

#[test]
unconstrained fn opening_funds_the_envelope() {
    let s = setup();
    let st = state(s);
    assert_eq(st.remaining, TOTAL);
    assert_eq(st.shares_left, SHARES);
    assert_eq(st.settled, 0);
    let c = config(s);
    assert_eq(c.sender, s.sender);
    assert_eq(c.total, TOTAL);
    assert_eq(c.shares, SHARES);
    assert_eq(c.expires_at, s.expires_at);
    let greeting = s.env.execute_utility_opts(
        ExecuteUtilityOptions::new().with_from(s.envelope),
        RedEnvelope::at(s.envelope).get_greeting(),
    );
    assert_eq(greeting.text[0], 0x48656c6c6f);
    assert_eq(balance(s, s.sender), SENDER_FUNDS - TOTAL);
    assert_books_balance(s);
}

#[test(should_fail)]
unconstrained fn an_envelope_opens_once() {
    let s = setup();
    open_with(s, TOTAL, SHARES, UNIT, s.expires_at, 2);
}

#[test(should_fail_with = "at least one share")]
unconstrained fn opening_needs_a_share() {
    let s = deploy();
    open_with(s, TOTAL, 0, UNIT, s.expires_at, 1);
}

#[test(should_fail_with = "total must be whole units")]
unconstrained fn opening_needs_whole_units() {
    let s = deploy();
    open_with(s, TOTAL + 1, SHARES, 10, s.expires_at, 1);
}

#[test(should_fail_with = "less than a unit a share")]
unconstrained fn opening_needs_a_unit_a_share() {
    let s = deploy();
    open_with(s, 20, 3, 10, s.expires_at, 1);
}

#[test(should_fail_with = "deadline already passed")]
unconstrained fn opening_needs_a_future_deadline() {
    let s = deploy();
    open_with(s, TOTAL, SHARES, UNIT, s.env.last_block_timestamp(), 1);
}

/// Three claims settle in one batch with one round; each share goes to its claim address, as the rules split it.
#[test]
unconstrained fn claims_settle_together_and_pay_their_claim_addresses() {
    let s = setup_with(5);
    let blocks = claim_three(s, 0);
    let before = state(s);
    assert_eq(before.remaining, TOTAL);
    let expected = expected_shares(before, three(s), BEACONS[0]);
    settle(s, three(s), blocks, BEACONS[0]);

    let after = state(s);
    let mut paid = 0;
    let mut best = 0;
    for i in 0..3 {
        let share = balance(s, s.claimers[i].address);
        std::println(f"share {i}: {share}");
        assert_eq(share, expected[i]);
        assert(share >= UNIT);
        paid += share;
        if share > best {
            best = share;
        }
    }
    assert_eq(after.remaining, TOTAL - paid);
    assert_eq(after.shares_left, 2);
    assert_eq(after.settled, 3);
    assert_eq(after.best, best);
    assert_books_balance(s);
}

/// The last share takes what is left, so every token of a fully claimed envelope reaches a claimer.
#[test]
unconstrained fn the_last_share_takes_the_rest() {
    let s = setup();
    let blocks = claim_three(s, 0);
    settle(s, three(s), blocks, BEACONS[0]);
    let mut paid = 0;
    for i in 0..3 {
        paid += balance(s, s.claimers[i].address);
    }
    assert_eq(paid, TOTAL);
    assert_eq(state(s).remaining, 0);
    assert_eq(state(s).shares_left, 0);
    assert_books_balance(s);
}

/// Claims settle across batches with the same rules, each batch with its own round.
#[test]
unconstrained fn later_claims_settle_in_a_later_batch() {
    let s = setup();
    let first = claim_at(s, s.claimers[0], claim_time(s, 0, 0));
    settle(s, [s.claimers[0].address, AztecAddress::zero(), AztecAddress::zero(), AztecAddress::zero()], [first, 0, 0, 0], BEACONS[0]);
    let mid = state(s);
    let second = claim_at(s, s.claimers[1], claim_time(s, 1, 0));
    let third = claim_at(s, s.claimers[2], claim_time(s, 1, 1));
    let recipients = [s.claimers[1].address, s.claimers[2].address, AztecAddress::zero(), AztecAddress::zero()];
    let expected = expected_shares(mid, recipients, BEACONS[1]);
    settle(s, recipients, [second, third, 0, 0], BEACONS[1]);
    assert_eq(balance(s, s.claimers[1].address), expected[0]);
    assert_eq(balance(s, s.claimers[2].address), expected[1]);
    assert_eq(expected[1], mid.remaining - expected[0]);
    assert_eq(state(s).settled, 3);
    assert_books_balance(s);
}

/// With one share, a second claim settles to nothing and moves no funds.
#[test]
unconstrained fn a_claim_after_the_last_share_gets_nothing() {
    let s = setup_with(1);
    let blocks = claim_three(s, 0);
    settle(s, three(s), blocks, BEACONS[0]);
    assert_eq(balance(s, s.claimers[0].address), TOTAL);
    assert_eq(balance(s, s.claimers[1].address), 0);
    assert_eq(balance(s, s.claimers[2].address), 0);
    let after = state(s);
    assert_eq(after.settled, 3);
    assert_eq(after.shares_left, 0);
    assert_books_balance(s);
}

#[test(should_fail)]
unconstrained fn one_claim_per_account() {
    let s = setup();
    let _ = claim_at(s, s.claimers[0], claim_time(s, 0, 0));
    // Another claim address does not make it another claim.
    let _ = claim_to(s, s.claimers[0].account, s.claimers[1].address, claim_time(s, 0, 1));
}

#[test(should_fail_with = "envelope expired")]
unconstrained fn claims_close_at_the_deadline() {
    let s = setup();
    s.env.mine_block_at(s.expires_at);
    let _ = claim_at(s, s.claimers[0], s.expires_at + 10);
}

#[test(should_fail_with = "recipient required")]
unconstrained fn a_claim_needs_a_claim_address() {
    let s = setup();
    let _ = claim_to(s, s.claimers[0].account, AztecAddress::zero(), claim_time(s, 0, 0));
}

#[test(should_fail_with = "wrong drand round")]
unconstrained fn settle_rejects_another_round() {
    let s = setup();
    let blocks = claim_three(s, 0);
    settle(s, three(s), blocks, BEACONS[1]);
}

/// Leaving the latest claim out would move the round earlier: the round must follow the claims it settles.
#[test(should_fail_with = "wrong drand round")]
unconstrained fn settle_rejects_a_round_before_a_claim() {
    let s = setup();
    let first = claim_at(s, s.claimers[0], claim_time(s, 0, 0));
    let second = claim_at(s, s.claimers[1], claim_time(s, 1, 0));
    settle(s, [s.claimers[0].address, s.claimers[1].address, AztecAddress::zero(), AztecAddress::zero()], [first, second, 0, 0], BEACONS[0]);
}

#[test(should_fail)]
unconstrained fn settle_rejects_a_forged_signature() {
    let s = setup();
    let blocks = claim_three(s, 0);
    let mut forged = BEACONS[1];
    forged.round = BEACONS[0].round;
    settle(s, three(s), blocks, forged);
}

/// A later block also holds the claim's marker in its tree, but did not insert it: claiming it would pick a later round.
#[test(should_fail_with = "claim landed before that block")]
unconstrained fn settle_rejects_a_later_claim_block() {
    let s = setup();
    let block = claim_at(s, s.claimers[0], claim_time(s, 0, 0));
    s.env.mine_block();
    settle(s, [s.claimers[0].address, AztecAddress::zero(), AztecAddress::zero(), AztecAddress::zero()], [block + 1, 0, 0, 0], BEACONS[0]);
}

#[test(should_fail_with = "claim landed after that block")]
unconstrained fn settle_rejects_an_earlier_claim_block() {
    let s = setup();
    let block = claim_at(s, s.claimers[0], claim_time(s, 0, 0));
    settle(s, [s.claimers[0].address, AztecAddress::zero(), AztecAddress::zero(), AztecAddress::zero()], [block - 1, 0, 0, 0], BEACONS[0]);
}

/// The settler cannot pick the order the shares are split in.
#[test(should_fail_with = "claims out of order")]
unconstrained fn settle_takes_claims_in_order() {
    let s = setup();
    let blocks = claim_three(s, 0);
    settle(s, [s.claimers[1].address, s.claimers[0].address, s.claimers[2].address, AztecAddress::zero()], [blocks[1], blocks[0], blocks[2], 0], BEACONS[0]);
}

#[test(should_fail_with = "claims out of order")]
unconstrained fn settle_takes_no_gaps() {
    let s = setup();
    let blocks = claim_three(s, 0);
    settle(s, [s.claimers[0].address, AztecAddress::zero(), s.claimers[2].address, AztecAddress::zero()], [blocks[0], 0, blocks[2], 0], BEACONS[0]);
}

#[test(should_fail_with = "no claim to settle")]
unconstrained fn settle_needs_a_claim() {
    let s = setup();
    settle(s, [AztecAddress::zero(); 4], [0; 4], BEACONS[0]);
}

/// A claim settles once: its note is gone after its settle.
#[test(should_fail_with = "claim not found")]
unconstrained fn a_claim_settles_once() {
    let s = setup();
    let block = claim_at(s, s.claimers[0], claim_time(s, 0, 0));
    let one = [s.claimers[0].address, AztecAddress::zero(), AztecAddress::zero(), AztecAddress::zero()];
    settle(s, one, [block, 0, 0, 0], BEACONS[0]);
    settle(s, one, [block, 0, 0, 0], BEACONS[0]);
}

/// The settler's own share goes straight to its account, as its claim address approved.
#[test]
unconstrained fn the_settlers_own_share_goes_to_its_account() {
    let s = setup();
    let blocks = claim_three(s, 0);
    let expected = expected_shares(state(s), three(s), BEACONS[0]);
    let me = s.claimers[1];
    let nonce = 0x5e771e;
    let hint = Hint { kind: PAYOUT, caller: s.envelope, amount: 0, meta: META, nonce, transfer_nonce: 0 };
    s.env.execute_utility_opts(
        ExecuteUtilityOptions::new().with_from(me.address),
        DoublerBet::at(me.address).store_hint(Doubler::payout_inner_hash(me.account, nonce), hint),
    );
    settle_opts(s, three(s), blocks, BEACONS[0], 1, me.account, nonce, [s.envelope, me.address]);
    assert_eq(balance(s, me.account), expected[1]);
    assert_eq(balance(s, me.address), 0);
    assert_eq(balance(s, s.claimers[0].address), expected[0]);
    assert_eq(balance(s, s.claimers[2].address), expected[2]);
    assert_books_balance(s);
}

/// Nobody redirects a share its claim address did not approve.
#[test(should_fail)]
unconstrained fn a_settler_cannot_take_another_share() {
    let s = setup();
    let blocks = claim_three(s, 0);
    settle_opts(s, three(s), blocks, BEACONS[0], 0, s.relayer, 7, [s.envelope, s.claimers[0].address]);
}

/// A share paid to a claim address goes home through the claim address's own sweep.
#[test]
unconstrained fn a_claim_address_sweeps_home() {
    let s = setup();
    let blocks = claim_three(s, 0);
    settle(s, three(s), blocks, BEACONS[0]);
    let c = s.claimers[0];
    let held = balance(s, c.address);
    let call = OxideToken::at(s.token).transfer(c.address, c.account, held, META, 3);
    let hint = Hint { kind: SWEEP, caller: s.relayer, amount: held, meta: META, nonce: 3, transfer_nonce: 0 };
    s.env.execute_utility_opts(
        ExecuteUtilityOptions::new().with_from(c.address),
        DoublerBet::at(c.address).store_hint(
            compute_inner_authwit_hash([s.relayer.to_field(), call.selector.to_field(), hash_args(call.args)]),
            hint,
        ),
    );
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([c.address]), call);
    assert_eq(balance(s, c.address), 0);
    assert_eq(balance(s, c.account), held);
}

/// After the deadline and its grace, anyone sends the rest back to the sender.
#[test]
unconstrained fn the_rest_goes_back_after_the_deadline() {
    let s = setup_with(5);
    let blocks = claim_three(s, 0);
    settle(s, three(s), blocks, BEACONS[0]);
    let rest = state(s).remaining;
    let funds = balance(s, s.sender);
    s.env.mine_block_at(s.expires_at + REFUND_GRACE);
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.envelope]), RedEnvelope::at(s.envelope).refund());
    let after = state(s);
    assert_eq(balance(s, s.sender), funds + rest);
    assert_eq(after.remaining, 0);
    assert_eq(after.shares_left, 0);
    assert_eq(after.refunded, rest);
    assert_books_balance(s);
}

#[test(should_fail_with = "envelope still open")]
unconstrained fn the_rest_waits_for_the_grace() {
    let s = setup();
    s.env.mine_block_at(s.expires_at + REFUND_GRACE - 1);
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.envelope]), RedEnvelope::at(s.envelope).refund());
}

#[test(should_fail_with = "nothing left")]
unconstrained fn a_fully_claimed_envelope_returns_nothing() {
    let s = setup();
    let blocks = claim_three(s, 0);
    settle(s, three(s), blocks, BEACONS[0]);
    s.env.mine_block_at(s.expires_at + REFUND_GRACE);
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.envelope]), RedEnvelope::at(s.envelope).refund());
}

/// A claim nobody settled before the rest went back settles to nothing.
#[test]
unconstrained fn a_claim_still_waiting_at_the_refund_gets_nothing() {
    let s = setup();
    let block = claim_at(s, s.claimers[0], claim_time(s, 0, 0));
    s.env.mine_block_at(s.expires_at + REFUND_GRACE);
    s.env.call_private_opts(s.relayer, CallPrivateOptions::new().with_additional_scopes([s.envelope]), RedEnvelope::at(s.envelope).refund());
    assert_eq(balance(s, s.sender), SENDER_FUNDS);
    settle(s, [s.claimers[0].address, AztecAddress::zero(), AztecAddress::zero(), AztecAddress::zero()], [block, 0, 0, 0], BEACONS[0]);
    assert_eq(balance(s, s.claimers[0].address), 0);
    assert_eq(state(s).settled, 1);
}

/// Every share is a whole number of units between one unit and twice the average left, and leaves a unit for each
/// share after it; the last share is the rest.
#[test]
unconstrained fn split_follows_the_wechat_rule() {
    let randoms: [u128; 6] = [0, 1, 7, 99999, 0xffffffffffffffffffffffffffffffff, 123456789];
    for r in randoms {
        for left in 1..6 {
            let remaining: u128 = 1000;
            let unit: u128 = 10;
            let share = RedEnvelope::split(remaining, left, unit, r);
            assert_eq(share % unit, 0);
            if left == 1 {
                assert_eq(share, remaining);
            } else {
                assert(share >= unit);
                assert(share <= 2 * remaining / (left as u128));
                assert(remaining - share >= unit * (left as u128 - 1));
            }
        }
    }
    // With exactly a unit a share, every share is one unit.
    assert_eq(RedEnvelope::split(30, 3, 10, 12345), 10);
}

/// The wallet mirrors claim_random, claim_marker and split (packages/sdk/src/services/redEnvelope/redEnvelopeRules.ts).
/// Its tests hold the same vectors, so either side drifting fails.
#[test]
unconstrained fn rules_match_the_wallet() {
    let b = BEACONS[0];
    let recipient = AztecAddress::from_field(0x1234);
    let random = RedEnvelope::claim_random(b.sig_x, b.sig_y, recipient);
    assert_eq(random, 0x230da3b10dcdead8d252101a0b89c99e);
    assert_eq(RedEnvelope::claim_marker(recipient), 0x2731dc925cf4250e7823a45c0d786ae33ea9ea7f461cd01706a092daee792316);
    assert_eq(RedEnvelope::split(1000, 3, 10, 12345), 40);
    assert_eq(RedEnvelope::split(1000, 3, 10, random), 410);
    assert_eq(RedEnvelope::split(10000, 5, 1, random), 3103);
}
