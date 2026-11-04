// The settlement: Alice +25, Bob -5, Carol -20, close.
use crate::{
    Pot,
    test::utils::{
        approve, approve_hash, balance, cast, change, closing, contribute, execute, execute_raw,
        proposal, propose, relay_approve, settlement, state, wallet,
    },
};
use aztec::{protocol::address::AztecAddress, test::helpers::test_environment::CallPrivateOptions};
use pot_lib::MAX_MEMBERS;

#[test]
unconstrained fn settlement_runs_at_threshold() {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);

    assert_eq(balance(w, c.pot, w.alice), 45);
    assert_eq(balance(w, c.pot, w.bob), 15);
    assert_eq(balance(w, c.pot, w.carol), 0);
    assert(state(w, c.pot).closed);
    assert(w.env.execute_utility(Pot::at(c.pot).is_closed()));
    assert(w.env.execute_utility(Pot::at(c.pot).executed(p.hash())));
    assert_eq(wallet(w, c.pot), 60);
}

#[test(should_fail_with = "not enough approvals")]
unconstrained fn proposer_alone_cannot_run() {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    execute(w, c.pot, w.alice, p, [w.alice]);
}

#[test]
unconstrained fn any_two_members_suffice() {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.carol, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.carol, p, [w.bob, w.carol]);
    assert_eq(balance(w, c.pot, w.alice), 45);
    assert_eq(balance(w, c.pot, w.carol), 0);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn non_member_cannot_approve() {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.eve, p);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn run_listing_a_non_member_fails() {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    execute(w, c.pot, w.eve, p, [w.alice, w.eve]);
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn member_approves_once() {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    approve(w, c.pot, w.bob, p);
}

unconstrained fn approved_settlement() -> (crate::test::utils::Cast, pot_lib::proposal::Proposal) {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    (c, p)
}

#[test(should_fail_with = "approvers must be strictly increasing")]
unconstrained fn approvers_out_of_order_fail() {
    let (c, p) = approved_settlement();
    let w = c.w;
    let mut approvers = [AztecAddress::zero(); MAX_MEMBERS];
    let low_first = crate::test::utils::sorted([w.alice, w.bob]);
    approvers[0] = low_first[1];
    approvers[1] = low_first[0];
    execute_raw(w, c.pot, w.bob, p, approvers);
}

#[test(should_fail_with = "approvers must be strictly increasing")]
unconstrained fn approver_listed_twice_fails() {
    let (c, p) = approved_settlement();
    let w = c.w;
    let mut approvers = [AztecAddress::zero(); MAX_MEMBERS];
    approvers[0] = w.bob;
    approvers[1] = w.bob;
    execute_raw(w, c.pot, w.bob, p, approvers);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn approval_binds_the_amounts() {
    let (c, _) = approved_settlement();
    let w = c.w;
    let altered = closing(change(
        change(change(proposal(w), w.alice, 24, 0), w.bob, 0, 5),
        w.carol,
        0,
        19,
    ));
    execute(w, c.pot, w.bob, altered, [w.alice, w.bob]);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn approval_binds_the_salt() {
    let (c, p) = approved_settlement();
    let w = c.w;
    let mut salted = p;
    salted.salt = 2;
    execute(w, c.pot, w.bob, salted, [w.alice, w.bob]);
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn proposal_runs_once() {
    let c = cast();
    let w = c.w;
    let p = change(change(proposal(w), w.alice, 5, 0), w.bob, 0, 5);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
    assert_eq(balance(w, c.pot, w.alice), 25);
    assert_eq(balance(w, c.pot, w.bob), 15);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
}

#[test]
unconstrained fn anyone_can_run_an_approved_proposal() {
    let (c, p) = approved_settlement();
    let w = c.w;
    execute(w, c.pot, w.eve, p, [w.alice, w.bob]);
    assert_eq(balance(w, c.pot, w.alice), 45);
    assert_eq(balance(w, c.pot, w.bob), 15);
    assert_eq(balance(w, c.pot, w.carol), 0);
    assert(state(w, c.pot).closed);
}

#[test]
unconstrained fn relayed_approval_counts() {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    relay_approve(w, c.pot, w.bob, p.hash());
    execute(w, c.pot, w.relayer, p, [w.alice, w.bob]);
    assert_eq(balance(w, c.pot, w.alice), 45);
}

#[test(should_fail_with = "Unknown auth witness for message hash")]
unconstrained fn relayed_approval_needs_the_authwit() {
    let c = cast();
    let w = c.w;
    let p = settlement(c);
    propose(w, c.pot, w.alice, p);
    let _ = w.env.call_private_opts(
        w.relayer,
        CallPrivateOptions::new().with_additional_scopes([c.pot, w.bob]),
        Pot::at(c.pot).approve(w.bob, p.hash(), 1),
    );
}

#[test(should_fail_with = "proposal has expired")]
unconstrained fn expired_proposal_cannot_run() {
    let (c, p) = approved_settlement();
    let w = c.w;
    w.env.mine_block_at(p.valid_until);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
}

// Alice +25, Bob -5.
unconstrained fn balance_creating(c: crate::test::utils::Cast) -> pot_lib::proposal::Proposal {
    let w = c.w;
    change(change(proposal(w), w.alice, 25, 0), w.bob, 0, 5)
}

#[test(should_fail_with = "proposal must preserve the sum of balances")]
unconstrained fn proposal_cannot_create_balance() {
    let c = cast();
    propose(c.w, c.pot, c.w.alice, balance_creating(c));
}

#[test(should_fail_with = "proposal must preserve the sum of balances")]
unconstrained fn approved_balance_creation_cannot_run() {
    let c = cast();
    let w = c.w;
    let p = balance_creating(c);
    approve_hash(w, c.pot, w.alice, p.hash());
    approve_hash(w, c.pot, w.bob, p.hash());
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
}

#[test(should_fail_with = "debit exceeds balance")]
unconstrained fn debit_cannot_exceed_balance() {
    let c = cast();
    let w = c.w;
    let p = change(change(proposal(w), w.alice, 30, 0), w.carol, 0, 30);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
}

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn changes_only_members() {
    let c = cast();
    let w = c.w;
    let p = change(change(proposal(w), w.alice, 0, 10), w.eve, 10, 0);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
}

#[test]
unconstrained fn contribution_between_approval_and_run_is_kept() {
    let (c, p) = approved_settlement();
    let w = c.w;
    contribute(w, c.pot, w.carol, 10);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
    assert_eq(balance(w, c.pot, w.carol), 10);
    assert_eq(balance(w, c.pot, w.alice), 45);
    assert_eq(balance(w, c.pot, w.bob), 15);
}

#[test(should_fail_with = "pot is closed")]
unconstrained fn closed_pot_runs_no_proposal() {
    let (c, p) = approved_settlement();
    let w = c.w;
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
    let next = change(change(proposal(w), w.alice, 0, 5), w.bob, 5, 0);
    propose(w, c.pot, w.alice, next);
    approve(w, c.pot, w.bob, next);
    execute(w, c.pot, w.bob, next, [w.alice, w.bob]);
}
