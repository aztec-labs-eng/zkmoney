//! The cast and the calls a wallet makes. TestToken stands in for the Oxide token: the pot calls
//! it through the Oxide interface (same `transfer` selector), and the tests reach its own functions
//! by selector, since a crate cannot import both tokens' interfaces.

use crate::Pot;
use aztec::{
    context::{PrivateCall, PublicCall, UtilityCall},
    protocol::{abis::function_selector::FunctionSelector, address::AztecAddress, traits::ToField},
    test::helpers::{
        authwit::add_private_authwit_from_call,
        test_environment::{CallPrivateOptions, DeployOptions, TestEnvironment},
    },
};
use oxide_token_contract::OxideToken;
use pot_lib::{
    config::{compute_link_invitee, PotConfig},
    MAX_MEMBERS,
    notes::{RefundNote, ShareNote},
    proposal::Proposal,
};

pub global START: u128 = 100;
pub global MIN: u128 = 20;
/// The pot's `transfer_cap`, so the most one member holds.
pub global TRANSFER_CAP: u128 = 50;
pub global DAY: u64 = 86_400;
pub global POT_SECRET: Field = 0x907;
pub global META: [Field; 7] = [1, 2, 3, 4, 5, 6, 7];
pub global TAG: Field = 0x746167;

pub struct World {
    pub env: TestEnvironment,
    pub token: AztecAddress,
    pub alice: AztecAddress,
    pub bob: AztecAddress,
    pub carol: AztecAddress,
    pub dave: AztecAddress,
    pub frank: AztecAddress,
    pub eve: AztecAddress,
    pub vendor: AztecAddress,
    pub relayer: AztecAddress,
    minter: AztecAddress,
    /// Every contract account, so `members_of` can read the members back from the pot.
    people: BoundedVec<AztecAddress, 16>,
    pots: BoundedVec<PotSetup, 4>,
}

pub struct PotSetup {
    pub address: AztecAddress,
    pub config: PotConfig,
    pub invites: [Field; MAX_MEMBERS],
}

/// Members and Eve hold contract accounts, which can give authwits; each wallet holds 100.
pub unconstrained fn world() -> World {
    let mut env = TestEnvironment::new();
    let alice = env.create_contract_account();
    let bob = env.create_contract_account();
    let carol = env.create_contract_account();
    let dave = env.create_contract_account();
    let frank = env.create_contract_account();
    let eve = env.create_contract_account();
    let vendor = env.create_light_account();
    let relayer = env.create_light_account();
    let minter = env.create_light_account();
    let token = deploy_token(&mut env, minter);
    let mut people = BoundedVec::new();
    for account in [alice, bob, carol, dave, frank, eve] {
        mint(env, token, minter, account, START);
        people.push(account);
    }
    let pots = BoundedVec::new();
    World { env, token, alice, bob, carol, dave, frank, eve, vendor, relayer, minter, people, pots }
}

/// Another contract account holding 100.
pub unconstrained fn new_member(w: &mut World) -> AztecAddress {
    let account = w.env.create_contract_account();
    mint(w.env, w.token, w.minter, account, START);
    w.people.push(account);
    account
}

unconstrained fn deploy_token(env: &mut TestEnvironment, minter: AztecAddress) -> AztecAddress {
    // name: str<31>, symbol: str<31>, decimals: u8, minter: AztecAddress
    let mut args = [0; 64];
    args[62] = 18;
    args[63] = minter.to_field();
    let constructor = PublicCall::<_, _, ()>::new(
        AztecAddress::zero(),
        comptime { FunctionSelector::from_signature("constructor(str<31>,str<31>,u8,(Field))") },
        "constructor",
        args,
    );
    env.deploy("../../test_token@test_token/TestToken").with_public_initializer(minter, constructor)
}

unconstrained fn mint(
    env: TestEnvironment,
    token: AztecAddress,
    minter: AztecAddress,
    to: AztecAddress,
    amount: u128,
) {
    env.call_private(
        minter,
        PrivateCall::<_, _, ()>::new(
            token,
            comptime { FunctionSelector::from_signature("mint_to_private((Field),u128)") },
            "mint_to_private",
            [to.to_field(), amount as Field],
        ),
    );
}

/// What a wallet shows: the token's balance of `owner`.
pub unconstrained fn wallet(w: World, owner: AztecAddress) -> u128 {
    w.env.execute_utility(UtilityCall::<_, _, u128>::new(
        w.token,
        comptime { FunctionSelector::from_signature("balance_of((Field))") },
        "balance_of",
        [owner.to_field()],
    ))
}

pub unconstrained fn now(w: World) -> u64 {
    w.env.last_block_timestamp()
}

/// Each call mines a block, so the next block number never repeats.
unconstrained fn fresh_nonce(w: World) -> Field {
    w.env.next_block_number() as Field + 0x6e6f6e6365
}

pub unconstrained fn scoped(pot: AztecAddress) -> CallPrivateOptions<1, 0> {
    CallPrivateOptions::new().with_additional_scopes([pot])
}

// =============================================
// POTS
// =============================================

pub unconstrained fn no_invites() -> [Field; MAX_MEMBERS] {
    [0; MAX_MEMBERS]
}

/// The secret of the link `account` gets.
pub fn secret(account: AztecAddress) -> Field {
    account.to_field() + 0x5ec
}

pub fn link(account: AztecAddress) -> Field {
    compute_link_invitee(secret(account))
}

/// Links for Alice, Bob, Carol, Dave and Frank.
pub unconstrained fn cast_invites(w: World) -> [Field; MAX_MEMBERS] {
    let mut invites = no_invites();
    invites[0] = link(w.alice);
    invites[1] = link(w.bob);
    invites[2] = link(w.carol);
    invites[3] = link(w.dave);
    invites[4] = link(w.frank);
    invites
}

pub unconstrained fn pot_config(w: World, threshold: u8, max_members: u8) -> PotConfig {
    PotConfig {
        token: w.token,
        transfer_cap: TRANSFER_CAP,
        min_contribution: MIN,
        threshold,
        max_members,
        expires_at: now(w) + 30 * DAY,
    }
}

/// The counterfactual escrow. The TXE derives every key from `secret`, so this pot has the signing
/// key a wallet's pot has none of (see `Pot`).
pub unconstrained fn deploy_pot(
    w: &mut World,
    secret: Field,
    config: PotConfig,
    invites: [Field; MAX_MEMBERS],
) -> PotSetup {
    let address =
        w.env.deploy_opts(DeployOptions::new().with_secret(secret), "Pot").without_initializer();
    let setup = PotSetup { address, config, invites };
    w.pots.push(setup);
    setup
}

unconstrained fn setup_of(w: World, pot: AztecAddress) -> PotSetup {
    let mut found = Option::none();
    for i in 0..w.pots.len() {
        if w.pots.get(i).address == pot {
            found = Option::some(w.pots.get(i));
        }
    }
    found.expect(f"unknown pot")
}

/// The account that claimed each invite: what a wallet reads from the members' notes.
pub unconstrained fn members_of(w: World, pot: AztecAddress) -> [AztecAddress; MAX_MEMBERS] {
    let invites = pot_invites(w, pot);
    let mut members = [AztecAddress::zero(); MAX_MEMBERS];
    for p in 0..w.people.len() {
        let account = w.people.get(p);
        if is_member(w, pot, account) {
            let invitee = share_note(w, pot, account).unwrap().invitee;
            for i in 0..MAX_MEMBERS {
                if invites[i] == invitee {
                    members[i] = account;
                }
            }
        }
    }
    members
}

/// Alice's 2-of-5 pot with a minimum of 20, expiring 30 days out, not yet opened.
pub unconstrained fn cast_pot(w: &mut World, secret: Field) -> PotSetup {
    let invites = cast_invites(*w);
    let config = pot_config(*w, 2, 5);
    deploy_pot(w, secret, config, invites)
}

pub struct Cast {
    pub w: World,
    pub pot: AztecAddress,
    pub setup: PotSetup,
}

/// Alice opened with 20; Bob and Carol claimed their invites with 20 each.
pub unconstrained fn cast() -> Cast {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    open(w, setup, MIN);
    join(w, setup, w.bob, MIN);
    join(w, setup, w.carol, MIN);
    Cast { w, pot: setup.address, setup }
}

// =============================================
// CALLS
// =============================================

pub unconstrained fn authorize_transfer(
    w: World,
    from: AztecAddress,
    pot: AztecAddress,
    amount: u128,
    nonce: Field,
) {
    add_private_authwit_from_call(
        w.env,
        from,
        pot,
        OxideToken::at(w.token).transfer(from, pot, amount, META, nonce),
    );
}

/// Alice opens the pot and joins it with `amount`.
pub unconstrained fn open(w: World, setup: PotSetup, amount: u128) {
    open_with(w, setup, setup.config, setup.invites);
    join(w, setup, w.alice, amount);
}

/// Alice opens with `config` and `invites` in place of the setup's.
pub unconstrained fn open_with(
    w: World,
    setup: PotSetup,
    config: PotConfig,
    invites: [Field; MAX_MEMBERS],
) {
    let pot = setup.address;
    w.env.call_private_opts(w.alice, scoped(pot), Pot::at(pot).open(config, invites));
}

/// Joins with `account`'s link.
pub unconstrained fn join(w: World, setup: PotSetup, account: AztecAddress, amount: u128) {
    join_with(w, setup, account, secret(account), amount);
}

/// Joins with the link that carries `invite_secret`.
pub unconstrained fn join_with(
    w: World,
    setup: PotSetup,
    account: AztecAddress,
    invite_secret: Field,
    amount: u128,
) {
    let pot = setup.address;
    let nonce = fresh_nonce(w);
    authorize_transfer(w, account, pot, amount, nonce);
    w.env.call_private_opts(
        account,
        scoped(pot),
        Pot::at(pot).join(account, invite_secret, TAG, amount, META, nonce, 0),
    );
}

pub unconstrained fn contribute(w: World, pot: AztecAddress, account: AztecAddress, amount: u128) {
    let nonce = fresh_nonce(w);
    authorize_transfer(w, account, pot, amount, nonce);
    w.env.call_private_opts(
        account,
        scoped(pot),
        Pot::at(pot).contribute(account, amount, META, nonce, 0),
    );
}

/// The sponsored rail: a relayer sends the join under the joiner's authwits for the join and
/// its transfer.
pub unconstrained fn relay_join(w: World, setup: PotSetup, account: AztecAddress, amount: u128) {
    let pot = setup.address;
    let nonce = fresh_nonce(w);
    authorize_transfer(w, account, pot, amount, nonce);
    let call = Pot::at(pot).join(account, secret(account), TAG, amount, META, nonce, nonce);
    add_private_authwit_from_call(w.env, account, w.relayer, call);
    w.env.call_private_opts(
        w.relayer,
        CallPrivateOptions::new().with_additional_scopes([pot, account]),
        call,
    );
}

pub unconstrained fn relay_contribute(
    w: World,
    pot: AztecAddress,
    account: AztecAddress,
    amount: u128,
) {
    let nonce = fresh_nonce(w);
    authorize_transfer(w, account, pot, amount, nonce);
    let call = Pot::at(pot).contribute(account, amount, META, nonce, nonce);
    add_private_authwit_from_call(w.env, account, w.relayer, call);
    w.env.call_private_opts(
        w.relayer,
        CallPrivateOptions::new().with_additional_scopes([pot, account]),
        call,
    );
}

pub unconstrained fn propose(
    w: World,
    pot: AztecAddress,
    member: AztecAddress,
    proposal: Proposal,
) {
    w.env.call_private_opts(member, scoped(pot), Pot::at(pot).propose(member, proposal, 0));
}

pub unconstrained fn approve(
    w: World,
    pot: AztecAddress,
    member: AztecAddress,
    proposal: Proposal,
) {
    approve_hash(w, pot, member, proposal.hash());
}

pub unconstrained fn approve_hash(w: World, pot: AztecAddress, member: AztecAddress, hash: Field) {
    w.env.call_private_opts(member, scoped(pot), Pot::at(pot).approve(member, hash, 0));
}

/// The sponsored rail: a relayer sends the call under the member's authwit. The member is scoped
/// in so their account can check it.
pub unconstrained fn relay_approve(w: World, pot: AztecAddress, member: AztecAddress, hash: Field) {
    let call = Pot::at(pot).approve(member, hash, fresh_nonce(w));
    add_private_authwit_from_call(w.env, member, w.relayer, call);
    w.env.call_private_opts(
        w.relayer,
        CallPrivateOptions::new().with_additional_scopes([pot, member]),
        call,
    );
}

pub unconstrained fn execute<let K: u32>(
    w: World,
    pot: AztecAddress,
    caller: AztecAddress,
    proposal: Proposal,
    approvers: [AztecAddress; K],
) {
    execute_raw(w, pot, caller, proposal, sorted(approvers));
}

pub unconstrained fn execute_raw(
    w: World,
    pot: AztecAddress,
    caller: AztecAddress,
    proposal: Proposal,
    approvers: [AztecAddress; MAX_MEMBERS],
) {
    w.env.call_private_opts(caller, scoped(pot), Pot::at(pot).execute(proposal, approvers));
}

pub unconstrained fn expire(w: World, pot: AztecAddress) {
    w.env.mine_block_at(setup_of(w, pot).config.expires_at);
}

/// A relayer closes the pot down: anyone can.
pub unconstrained fn close_down(w: World, pot: AztecAddress) {
    close_down_with(w, pot, members_of(w, pot));
}

/// Closes down with `members` in place of the pot's members.
pub unconstrained fn close_down_with(
    w: World,
    pot: AztecAddress,
    members: [AztecAddress; MAX_MEMBERS],
) {
    let call = Pot::at(pot).close_down(members);
    w.env.call_private_opts(w.relayer, scoped(pot), call);
}

pub unconstrained fn refund(w: World, pot: AztecAddress, account: AztecAddress) {
    refund_as(w, pot, account, account);
}

/// `caller` sends `account`'s refund.
pub unconstrained fn refund_as(
    w: World,
    pot: AztecAddress,
    caller: AztecAddress,
    account: AztecAddress,
) {
    w.env.call_private_opts(caller, scoped(pot), Pot::at(pot).refund(account));
}

// =============================================
// READS
// =============================================

pub unconstrained fn share_note(
    w: World,
    pot: AztecAddress,
    account: AztecAddress,
) -> Option<ShareNote> {
    let mut accounts = [AztecAddress::zero(); MAX_MEMBERS];
    accounts[0] = account;
    w.env.execute_utility(Pot::at(pot).get_shares(accounts))[0]
}

pub unconstrained fn shares(w: World, pot: AztecAddress, account: AztecAddress) -> u128 {
    share_note(w, pot, account).map_or(0, |note: ShareNote| note.shares)
}

/// What a wallet shows of the pot.
pub struct PotState {
    pub members: u8,
    pub closed_down: bool,
    pub shares: u128,
    pub balance: u128,
}

/// Before `close_down`, the members' shares and what the runs left of them; after, what
/// `close_down` counted.
pub unconstrained fn state(w: World, pot: AztecAddress) -> PotState {
    let state = w.env.execute_utility(Pot::at(pot).get_state());
    let mut members = 0;
    let mut held = 0;
    for p in 0..w.people.len() {
        let account = w.people.get(p);
        if is_member(w, pot, account) {
            members += 1;
            held += shares(w, pot, account);
        }
    }
    let mut balance = if state.paid < held {
        held - state.paid
    } else {
        0
    };
    let closed_down = w.env.execute_utility(Pot::at(pot).is_closed_down());
    if closed_down {
        let refunds: RefundNote = w.env.execute_utility(Pot::at(pot).get_refunds());
        held = refunds.shares;
        balance = refunds.balance;
    }
    PotState { members, closed_down, shares: held, balance }
}

pub unconstrained fn pot_invites(w: World, pot: AztecAddress) -> [Field; MAX_MEMBERS] {
    w.env.execute_utility(Pot::at(pot).get_invites())
}

pub unconstrained fn is_member(w: World, pot: AztecAddress, account: AztecAddress) -> bool {
    w.env.execute_utility(Pot::at(pot).is_member(account))
}

pub unconstrained fn invite_claimed(w: World, pot: AztecAddress, invitee: Field) -> bool {
    w.env.execute_utility(Pot::at(pot).invite_claimed(invitee))
}

// =============================================
// PROPOSALS
// =============================================

/// Valid for a day.
pub unconstrained fn pay(w: World, recipient: AztecAddress, amount: u128) -> Proposal {
    Proposal { salt: 1, valid_until: now(w) + DAY, recipient, amount }
}

pub unconstrained fn vendor_bill(w: World) -> Proposal {
    pay(w, w.vendor, 30)
}

/// Proposed by Alice, approved by Bob, run by Bob.
pub unconstrained fn run(w: World, pot: AztecAddress, p: Proposal) {
    propose(w, pot, w.alice, p);
    approve(w, pot, w.bob, p);
    execute(w, pot, w.bob, p, [w.alice, w.bob]);
}

/// Ascending, zero-padded.
pub unconstrained fn sorted<let K: u32>(
    accounts: [AztecAddress; K],
) -> [AztecAddress; MAX_MEMBERS] {
    let mut out = [AztecAddress::zero(); MAX_MEMBERS];
    for k in 0..K {
        let mut placed = accounts[k];
        for i in 0..MAX_MEMBERS {
            if i <= k {
                let current = out[i];
                if current.is_zero() {
                    out[i] = placed;
                    placed = AztecAddress::zero();
                } else if !placed.is_zero() & placed.to_field().lt(current.to_field()) {
                    out[i] = placed;
                    placed = current;
                }
            }
        }
    }
    out
}
