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
    config::{compute_link_invitee, compute_rows_hash, PotConfig},
    MAX_MEMBERS,
    MAX_PAYMENTS,
    MAX_ROWS,
    notes::StateNote,
    proposal::Proposal,
};

pub global START: u128 = 100;
pub global MIN: u128 = 20;
pub global DAY: u64 = 86_400;
pub global POT_SECRET: Field = 0x907;
pub global FRANK_SECRET: Field = 0xf4a2c;
pub global META: [Field; 7] = [1, 2, 3, 4, 5, 6, 7];
pub global TAG: Field = 0x746167;
global FRANK_NOTE: Field = 0x4672616e6b;

pub struct World {
    pub env: TestEnvironment,
    pub token: AztecAddress,
    pub alice: AztecAddress,
    pub bob: AztecAddress,
    pub carol: AztecAddress,
    pub dave: AztecAddress,
    pub frank: AztecAddress,
    pub eve: AztecAddress,
    pub bar: AztecAddress,
    pub relayer: AztecAddress,
    minter: AztecAddress,
}

pub struct PotSetup {
    pub address: AztecAddress,
    pub config: PotConfig,
    pub invitees: [Field; MAX_ROWS],
    pub labels: [Field; MAX_ROWS],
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
    let bar = env.create_light_account();
    let relayer = env.create_light_account();
    let minter = env.create_light_account();
    let token = deploy_token(&mut env, minter);
    for account in [alice, bob, carol, dave, frank, eve] {
        mint(env, token, minter, account, START);
    }
    World { env, token, alice, bob, carol, dave, frank, eve, bar, relayer, minter }
}

/// Another contract account holding 100.
pub unconstrained fn new_member(w: &mut World) -> AztecAddress {
    let account = w.env.create_contract_account();
    mint(w.env, w.token, w.minter, account, START);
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

pub unconstrained fn no_rows() -> ([Field; MAX_ROWS], [Field; MAX_ROWS]) {
    ([0; MAX_ROWS], [0; MAX_ROWS])
}

/// Bob, Carol and Dave by tag, and a link for Frank.
pub unconstrained fn cast_rows(w: World) -> ([Field; MAX_ROWS], [Field; MAX_ROWS]) {
    let (mut invitees, mut labels) = no_rows();
    invitees[0] = w.bob.to_field();
    invitees[1] = w.carol.to_field();
    invitees[2] = w.dave.to_field();
    invitees[3] = compute_link_invitee(FRANK_SECRET);
    labels[0] = 0x626f62;
    labels[1] = 0x6361726f6c;
    labels[2] = 0x64617665;
    labels[3] = FRANK_NOTE;
    (invitees, labels)
}

pub unconstrained fn pot_config(
    w: World,
    creator: AztecAddress,
    threshold: u8,
    max_members: u8,
    refund_at: u64,
    invitees: [Field; MAX_ROWS],
    labels: [Field; MAX_ROWS],
) -> PotConfig {
    PotConfig {
        creator,
        token: w.token,
        min_contribution: MIN,
        threshold,
        max_members,
        refund_at,
        rows_hash: compute_rows_hash(invitees, labels),
    }
}

/// The counterfactual escrow: keys from `secret`, the config as its immutables.
pub unconstrained fn deploy_pot(
    w: &mut World,
    secret: Field,
    config: PotConfig,
    invitees: [Field; MAX_ROWS],
    labels: [Field; MAX_ROWS],
) -> PotSetup {
    let address = w
        .env
        .deploy_opts(
            DeployOptions::new().with_secret(secret).with_immutables_hash(config.hash()),
            "Pot",
        )
        .without_initializer();
    PotSetup { address, config, invitees, labels }
}

/// Alice's 2-of-5 pot with a minimum of 20 and a refund date 30 days out, not yet opened.
pub unconstrained fn cast_pot(w: &mut World, secret: Field) -> PotSetup {
    let (invitees, labels) = cast_rows(*w);
    let config = pot_config(*w, w.alice, 2, 5, now(*w) + 30 * DAY, invitees, labels);
    deploy_pot(w, secret, config, invitees, labels)
}

pub struct Cast {
    pub w: World,
    pub pot: AztecAddress,
    pub setup: PotSetup,
}

/// Alice opened with 20; Bob and Carol claimed their rows with 20 each.
pub unconstrained fn cast() -> Cast {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    open(w, setup, MIN);
    join(w, setup.address, w.bob, 0, MIN);
    join(w, setup.address, w.carol, 0, MIN);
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

pub unconstrained fn open(w: World, setup: PotSetup, amount: u128) {
    open_with(w, setup, setup.config, setup.invitees, setup.labels, amount);
}

/// Opens with terms other than the address may commit to.
pub unconstrained fn open_with(
    w: World,
    setup: PotSetup,
    config: PotConfig,
    invitees: [Field; MAX_ROWS],
    labels: [Field; MAX_ROWS],
    amount: u128,
) {
    let creator = setup.config.creator;
    let nonce = fresh_nonce(w);
    authorize_transfer(w, creator, setup.address, amount, nonce);
    w.env.call_private_opts(
        creator,
        scoped(setup.address),
        Pot::at(setup.address).open(config, invitees, labels, TAG, amount, META, nonce),
    );
}

pub unconstrained fn join(
    w: World,
    pot: AztecAddress,
    account: AztecAddress,
    invite_secret: Field,
    amount: u128,
) {
    let nonce = fresh_nonce(w);
    authorize_transfer(w, account, pot, amount, nonce);
    w.env.call_private_opts(
        account,
        scoped(pot),
        Pot::at(pot).join(account, invite_secret, TAG, amount, META, nonce),
    );
}

pub unconstrained fn contribute(w: World, pot: AztecAddress, account: AztecAddress, amount: u128) {
    let nonce = fresh_nonce(w);
    authorize_transfer(w, account, pot, amount, nonce);
    w.env.call_private_opts(
        account,
        scoped(pot),
        Pot::at(pot).contribute(account, amount, META, nonce),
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

pub unconstrained fn withdraw(w: World, pot: AztecAddress, account: AztecAddress, amount: u128) {
    w.env.call_private_opts(account, scoped(pot), Pot::at(pot).withdraw(account, amount, 0));
}

pub unconstrained fn relay_withdraw(
    w: World,
    pot: AztecAddress,
    account: AztecAddress,
    amount: u128,
) {
    let call = Pot::at(pot).withdraw(account, amount, fresh_nonce(w));
    add_private_authwit_from_call(w.env, account, w.relayer, call);
    w.env.call_private_opts(
        w.relayer,
        CallPrivateOptions::new().with_additional_scopes([pot, account]),
        call,
    );
}

pub unconstrained fn push(
    w: World,
    pot: AztecAddress,
    caller: AztecAddress,
    account: AztecAddress,
    amount: u128,
) {
    w.env.call_private_opts(caller, scoped(pot), Pot::at(pot).push(account, amount));
}

// =============================================
// READS
// =============================================

pub unconstrained fn balance(w: World, pot: AztecAddress, account: AztecAddress) -> u128 {
    let mut accounts = [AztecAddress::zero(); MAX_MEMBERS];
    accounts[0] = account;
    w.env.execute_utility(Pot::at(pot).balances(accounts))[0]
}

pub unconstrained fn state(w: World, pot: AztecAddress) -> StateNote {
    w.env.execute_utility(Pot::at(pot).get_state())
}

pub unconstrained fn is_member(w: World, pot: AztecAddress, account: AztecAddress) -> bool {
    w.env.execute_utility(Pot::at(pot).is_member(account))
}

pub unconstrained fn row(w: World, pot: AztecAddress, invitee: Field) -> Pot::RowStatus {
    w.env.execute_utility(Pot::at(pot).row(invitee))
}

// =============================================
// PROPOSALS
// =============================================

pub unconstrained fn proposal(w: World) -> Proposal {
    Proposal {
        salt: 1,
        valid_until: now(w) + DAY,
        close: false,
        accounts: [AztecAddress::zero(); MAX_MEMBERS],
        credits: [0; MAX_MEMBERS],
        debits: [0; MAX_MEMBERS],
        recipients: [AztecAddress::zero(); MAX_PAYMENTS],
        amounts: [0; MAX_PAYMENTS],
    }
}

pub unconstrained fn closing(p: Proposal) -> Proposal {
    let mut out = p;
    out.close = true;
    out
}

/// Adds a change, keeping the accounts in increasing order.
pub unconstrained fn change(
    p: Proposal,
    account: AztecAddress,
    credit: u128,
    debit: u128,
) -> Proposal {
    let mut out = p;
    let mut count = 0;
    for i in 0..MAX_MEMBERS {
        if !p.accounts[i].is_zero() {
            count += 1;
        }
    }
    assert(count < MAX_MEMBERS, "too many changes");
    let mut at = count;
    for i in 0..MAX_MEMBERS {
        if (i < count) & (at == count) {
            if account.to_field().lt(p.accounts[i].to_field()) {
                at = i;
            }
        }
    }
    for i in 0..MAX_MEMBERS {
        if (i > at) & (i <= count) {
            out.accounts[i] = p.accounts[i - 1];
            out.credits[i] = p.credits[i - 1];
            out.debits[i] = p.debits[i - 1];
        }
    }
    out.accounts[at] = account;
    out.credits[at] = credit;
    out.debits[at] = debit;
    out
}

pub unconstrained fn pay(p: Proposal, recipient: AztecAddress, amount: u128) -> Proposal {
    let mut out = p;
    let slot = if p.recipients[0].is_zero() { 0 } else { 1 };
    out.recipients[slot] = recipient;
    out.amounts[slot] = amount;
    out
}

/// Alice +25, Bob -5, Carol -20, close.
pub unconstrained fn settlement(c: Cast) -> Proposal {
    let w = c.w;
    closing(
        change(
            change(change(proposal(w), w.alice, 25, 0), w.bob, 0, 5),
            w.carol,
            0,
            20,
        ),
    )
}

pub unconstrained fn refund_everyone(w: World) -> Proposal {
    closing(proposal(w))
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
