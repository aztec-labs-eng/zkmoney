// A sender's wallet answers the pot's utility hints, so it can lie in them. The TXE runs
// `call_private` on its own honest oracles, so these tests run the pot's function bodies here, where
// a hint can be mocked.
use crate::{
    Pot,
    test::utils::{
        Cast, cast, cast_pot, close_down, expire, join, link, members, META, MIN, open_with,
        POT_SECRET, world,
    },
};
use aztec::{
    context::{inputs::PrivateContextInputs, UtilityCall},
    protocol::{
        abis::{
            gas_settings::GasSettings, private_circuit_public_inputs::PrivateCircuitPublicInputs,
        },
        address::AztecAddress,
        traits::{Empty, Serialize},
    },
    test::helpers::txe_oracles,
};
use pot_lib::{MAX_MEMBERS, notes::ShareNote};
use std::test::OracleMock;

/// The sender's wallet answers `call` with `answer`.
unconstrained fn lie<let M: u32, let N: u32, T, R>(call: UtilityCall<M, N, T>, answer: R)
where
    R: Serialize,
{
    let _ = OracleMock::mock("aztec_utl_callUtilityFunction")
        .with_params((call.target_contract, call.selector, call.args))
        .returns(answer.serialize());
}

/// Sends `body` to the pot as a call from `msg_sender`, and mines it.
unconstrained fn send<Env>(
    c: Cast,
    msg_sender: AztecAddress,
    body: unconstrained fn[Env](PrivateContextInputs) -> PrivateCircuitPublicInputs,
) {
    // The context below discovers no notes itself.
    let _ = members(c.w, c.pot);
    let mut inputs = txe_oracles::set_private_txe_context(
        Option::some(c.pot),
        Option::none(),
        GasSettings::empty(),
    );
    inputs.call_context.msg_sender = msg_sender;
    let _ = body(inputs);
    txe_oracles::set_top_level_txe_context();
}

/// `close_down`'s own call. This context cannot send the share notes it reads again, so the lies
/// below come before any.
unconstrained fn count_shares(c: Cast) {
    send(
        c,
        c.pot,
        |inputs| super::__aztec_nr_internals__count_shares(inputs),
    );
}

/// Alice's pot, opened with no member yet.
unconstrained fn empty_pot() -> Cast {
    let mut w = world();
    let setup = cast_pot(&mut w, POT_SECRET);
    open_with(w, setup, setup.config, setup.invites);
    Cast { w, pot: setup.address, setup }
}

#[test(should_fail_with = "invite claimed by another member")]
unconstrained fn contribution_cannot_take_another_members_invite() {
    let c = cast();
    let w = c.w;
    lie(Pot::at(c.pot).invite_of(w.carol), link(w.bob));
    send(
        c,
        w.carol,
        |inputs| super::__aztec_nr_internals__contribute(inputs, w.carol, 10, META, 0, 0),
    );
}

#[test(should_fail_with = "invite claimed by another member")]
unconstrained fn refund_cannot_take_another_members_invite() {
    let c = cast();
    let w = c.w;
    expire(w, c.pot);
    close_down(w, c.pot);
    lie(Pot::at(c.pot).invite_of(w.carol), link(w.bob));
    send(
        c,
        w.carol,
        |inputs| super::__aztec_nr_internals__refund(inputs, w.carol),
    );
}

// Leaving Alice out burns her claimed invite, which the block cannot take.
#[test(should_fail_with = "Unable to insert values into tree NullifierTree")]
unconstrained fn count_cannot_leave_a_member_out() {
    let c = empty_pot();
    join(c.w, c.setup, c.w.alice, MIN);
    lie(
        Pot::at(c.pot).get_members(),
        [Option::<ShareNote>::none(); MAX_MEMBERS],
    );
    count_shares(c);
}

// Bob never joined, so no note backs the shares the lie gives him.
#[test(should_fail_with = "Failed to get a note")]
unconstrained fn count_cannot_take_an_unclaimed_invite() {
    let c = empty_pot();
    let mut listed = [Option::none(); MAX_MEMBERS];
    listed[1] = Option::some(ShareNote { account: c.w.bob, shares: MIN });
    lie(Pot::at(c.pot).get_members(), listed);
    count_shares(c);
}
