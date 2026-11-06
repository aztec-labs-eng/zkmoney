// The vendor bill: pay the vendor 30, close.
use crate::{
    Pot,
    test::utils::{
        approve, approve_hash, Cast, cast, closing, contribute, execute, execute_raw, pay, proposal,
        propose, relay_approve, run, shares, state, vendor_bill, wallet,
    },
};
use aztec::{protocol::address::AztecAddress, test::helpers::test_environment::CallPrivateOptions};
use pot_lib::{MAX_MEMBERS, proposal::Proposal};

#[test]
unconstrained fn bill_runs_at_threshold() {
    let c = cast();
    let w = c.w;
    let p = vendor_bill(w);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);

    assert_eq(wallet(w, w.vendor), 30);
    assert_eq(wallet(w, c.pot), 30);
    let s = state(w, c.pot);
    assert(s.closed);
    assert_eq(s.balance, 30);
    assert_eq(s.shares, 60);
    assert_eq(shares(w, c.pot, w.alice), 20);
    assert(w.env.execute_utility(Pot::at(c.pot).executed(p.hash())));
}

#[test(should_fail_with = "not enough approvals")]
unconstrained fn proposer_alone_cannot_run() {
    let c = cast();
    let w = c.w;
    let p = vendor_bill(w);
    propose(w, c.pot, w.alice, p);
    execute(w, c.pot, w.alice, p, [w.alice]);
}

#[test]
unconstrained fn any_two_members_suffice() {
    let c = cast();
    let w = c.w;
    let p = vendor_bill(w);
    propose(w, c.pot, w.carol, p);
    approve(w, c.pot, w.bob, p);
    execute(w, c.pot, w.carol, p, [w.bob, w.carol]);
    assert_eq(wallet(w, w.vendor), 30);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn non_member_cannot_approve() {
    let c = cast();
    let w = c.w;
    let p = vendor_bill(w);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.eve, p);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn run_listing_a_non_member_fails() {
    let c = cast();
    let w = c.w;
    let p = vendor_bill(w);
    propose(w, c.pot, w.alice, p);
    execute(w, c.pot, w.eve, p, [w.alice, w.eve]);
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn member_approves_once() {
    let c = cast();
    let w = c.w;
    let p = vendor_bill(w);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    approve(w, c.pot, w.bob, p);
}

unconstrained fn approved_bill() -> (Cast, Proposal) {
    let c = cast();
    let w = c.w;
    let p = vendor_bill(w);
    propose(w, c.pot, w.alice, p);
    approve(w, c.pot, w.bob, p);
    (c, p)
}

#[test(should_fail_with = "approvers must be strictly increasing")]
unconstrained fn approvers_out_of_order_fail() {
    let (c, p) = approved_bill();
    let w = c.w;
    let mut approvers = [AztecAddress::zero(); MAX_MEMBERS];
    let low_first = crate::test::utils::sorted([w.alice, w.bob]);
    approvers[0] = low_first[1];
    approvers[1] = low_first[0];
    execute_raw(w, c.pot, w.bob, p, approvers);
}

#[test(should_fail_with = "approvers must be strictly increasing")]
unconstrained fn approver_listed_twice_fails() {
    let (c, p) = approved_bill();
    let w = c.w;
    let mut approvers = [AztecAddress::zero(); MAX_MEMBERS];
    approvers[0] = w.bob;
    approvers[1] = w.bob;
    execute_raw(w, c.pot, w.bob, p, approvers);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn approval_binds_the_amount() {
    let (c, _) = approved_bill();
    let w = c.w;
    let altered = closing(pay(proposal(w), w.vendor, 29));
    execute(w, c.pot, w.bob, altered, [w.alice, w.bob]);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn approval_binds_the_recipient() {
    let (c, _) = approved_bill();
    let w = c.w;
    let altered = closing(pay(proposal(w), w.eve, 30));
    execute(w, c.pot, w.bob, altered, [w.alice, w.bob]);
}

#[test(should_fail_with = "cannot prove claim exists")]
unconstrained fn approval_binds_the_salt() {
    let (c, p) = approved_bill();
    let w = c.w;
    let mut salted = p;
    salted.salt = 2;
    execute(w, c.pot, w.bob, salted, [w.alice, w.bob]);
}

#[test(should_fail_with = "duplicate nullifiers")]
unconstrained fn proposal_runs_once() {
    let c = cast();
    let w = c.w;
    let p = pay(proposal(w), w.vendor, 5);
    run(w, c.pot, p);
    assert_eq(wallet(w, w.vendor), 5);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
}

#[test]
unconstrained fn anyone_can_run_an_approved_proposal() {
    let (c, p) = approved_bill();
    let w = c.w;
    execute(w, c.pot, w.eve, p, [w.alice, w.bob]);
    assert_eq(wallet(w, w.vendor), 30);
    assert(state(w, c.pot).closed);
}

#[test]
unconstrained fn relayed_approval_counts() {
    let c = cast();
    let w = c.w;
    let p = vendor_bill(w);
    propose(w, c.pot, w.alice, p);
    relay_approve(w, c.pot, w.bob, p.hash());
    execute(w, c.pot, w.relayer, p, [w.alice, w.bob]);
    assert_eq(wallet(w, w.vendor), 30);
}

#[test(should_fail_with = "Unknown auth witness for message hash")]
unconstrained fn relayed_approval_needs_the_authwit() {
    let c = cast();
    let w = c.w;
    let p = vendor_bill(w);
    propose(w, c.pot, w.alice, p);
    let _ = w.env.call_private_opts(
        w.relayer,
        CallPrivateOptions::new().with_additional_scopes([c.pot, w.bob]),
        Pot::at(c.pot).approve(w.bob, p.hash(), 1),
    );
}

#[test(should_fail_with = "proposal has expired")]
unconstrained fn expired_proposal_cannot_run() {
    let (c, p) = approved_bill();
    let w = c.w;
    w.env.mine_block_at(p.valid_until);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
}

#[test]
unconstrained fn contribution_between_approval_and_run_is_kept() {
    let (c, p) = approved_bill();
    let w = c.w;
    contribute(w, c.pot, w.carol, 10);
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
    assert_eq(shares(w, c.pot, w.carol), 30);
    let s = state(w, c.pot);
    assert_eq(s.shares, 70);
    assert_eq(s.balance, 40);
    assert_eq(wallet(w, c.pot), 40);
}

#[test(should_fail_with = "pot is closed")]
unconstrained fn closed_pot_runs_no_proposal() {
    let (c, p) = approved_bill();
    let w = c.w;
    execute(w, c.pot, w.bob, p, [w.alice, w.bob]);
    run(w, c.pot, pay(proposal(w), w.vendor, 5));
}
