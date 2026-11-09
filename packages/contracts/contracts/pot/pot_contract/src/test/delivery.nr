// Every key holder can send as the pot, so the pot never tags a constrained message from itself:
// whoever made a pot-to-pot handshake alone could advance its sequence.
use crate::test::utils::{cast, close_down, contribute, expire, refund, run, vendor_bill, World};
use aztec::{
    context::UtilityCall,
    messages::delivery::handshake::{AppSiloedHandshakeSecrets, GET_APP_SILOED_SECRETS_SELECTOR},
    protocol::{address::AztecAddress, traits::ToField},
    standard_addresses::STANDARD_HANDSHAKE_REGISTRY_ADDRESS,
    test::helpers::test_environment::ExecuteUtilityOptions,
};

/// The registry silos its answer to the caller, so it needs one.
unconstrained fn has_handshake(w: World, sender: AztecAddress, recipient: AztecAddress) -> bool {
    let secrets = w.env.execute_utility_opts(
        ExecuteUtilityOptions::new().with_from(recipient),
        UtilityCall::<_, _, Option<AppSiloedHandshakeSecrets>>::new(
            STANDARD_HANDSHAKE_REGISTRY_ADDRESS,
            GET_APP_SILOED_SECRETS_SELECTOR,
            "get_app_siloed_secrets",
            [sender.to_field(), recipient.to_field()],
        ),
    );
    secrets.is_some()
}

#[test]
unconstrained fn pot_never_sends_as_itself() {
    let c = cast();
    let w = c.w;
    contribute(w, c.pot, w.bob, 10);
    run(w, c.pot, vendor_bill(w));
    expire(w, c.pot);
    close_down(w, c.pot);
    refund(w, c.pot, w.carol);

    assert(!has_handshake(w, c.pot, c.pot));
    // Alice opened, Bob ran the payment, the relayer closed down and Carol took her refund.
    for sender in [w.alice, w.bob, w.relayer, w.carol] {
        assert(has_handshake(w, sender, c.pot));
    }
}
