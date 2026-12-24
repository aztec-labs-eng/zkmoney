use aztec::{
    authwit::entrypoint::FunctionCall,
    protocol::{
        abis::function_selector::FunctionSelector, address::AztecAddress,
        constants::CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS,
    },
};
use relay_ledger_contract::RelayLedger;

/// Refuses the calls that a batch of the FPC at `this` may not make. It may make any other call, and the user's
/// allowance bounds what that wastes: fee juice cannot be transferred, and user assets stay behind their own
/// authorization.
///
/// The FPC is the `msg_sender` of a dispatched call, so a contract that trusts its caller with something of the
/// caller's own is refused:
/// - The relay ledger debits its caller. A batch requests a relay through `relay_<n>_fields`, which charges the
///   allowance. The one ledger function open to a batch is the private `credit`, which only adds to a balance.
/// - The instance registry's public functions change its caller's code. Its private function publishes an instance.
///
/// A call into the FPC itself is private, because only a private call returns its `Charge` (gate.nr) to the batch.
pub fn assert_dispatchable(call: FunctionCall, this: AztecAddress, relay_ledger: AztecAddress) {
    if call.target_address == relay_ledger {
        assert(
            !call.is_public & (call.function_selector == credit_selector()),
            "relay ledger call other than credit",
        );
    }
    if call.is_public {
        assert(call.target_address != this, "public call into the FPC");
        assert(
            call.target_address != CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS,
            "public call to the instance registry",
        );
    }
    // The consumers of a dispatched call verify the authwits the user signed for this contract.
    assert(!call.hide_msg_sender, "sponsored calls must not hide msg_sender");
}

fn credit_selector() -> FunctionSelector {
    RelayLedger::at(AztecAddress::zero()).credit(AztecAddress::zero(), 0, 0).selector
}

mod test {
    use super::{assert_dispatchable, credit_selector};
    use aztec::{
        authwit::entrypoint::FunctionCall,
        protocol::{
            abis::function_selector::FunctionSelector, address::AztecAddress,
            constants::CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS, traits::FromField,
        },
    };
    use relay_ledger_contract::RelayLedger;

    global THIS: AztecAddress = AztecAddress::from_field(0xfec);
    global LEDGER: AztecAddress = AztecAddress::from_field(0x1ed);
    global OTHER: AztecAddress = AztecAddress::from_field(0x1234);
    global SELECTOR: FunctionSelector = FunctionSelector::from_field(0xabcd);

    fn call(target: AztecAddress, selector: FunctionSelector, is_public: bool) -> FunctionCall {
        FunctionCall {
            args_hash: 0,
            function_selector: selector,
            target_address: target,
            is_public,
            hide_msg_sender: false,
            is_static: false,
        }
    }

    #[test]
    fn any_call_to_another_contract_is_dispatchable() {
        assert_dispatchable(call(OTHER, SELECTOR, false), THIS, LEDGER);
        assert_dispatchable(call(OTHER, SELECTOR, true), THIS, LEDGER);
    }

    #[test]
    fn a_private_call_into_the_fpc_is_dispatchable() {
        assert_dispatchable(call(THIS, SELECTOR, false), THIS, LEDGER);
    }

    #[test(should_fail_with = "public call into the FPC")]
    fn a_public_call_into_the_fpc_is_refused() {
        assert_dispatchable(call(THIS, SELECTOR, true), THIS, LEDGER);
    }

    #[test]
    fn the_private_credit_is_dispatchable() {
        assert_dispatchable(call(LEDGER, credit_selector(), false), THIS, LEDGER);
    }

    #[test(should_fail_with = "relay ledger call other than credit")]
    fn a_direct_relay_request_is_refused() {
        let request = RelayLedger::at(LEDGER).request_relay_16_fields(std::mem::zeroed(), [0; 16]);
        assert_dispatchable(call(LEDGER, request.selector, false), THIS, LEDGER);
    }

    #[test(should_fail_with = "relay ledger call other than credit")]
    fn a_public_ledger_call_is_refused() {
        // The calldata names the function that runs, so a public call may name `credit` and run another.
        assert_dispatchable(call(LEDGER, credit_selector(), true), THIS, LEDGER);
    }

    #[test(should_fail_with = "public call to the instance registry")]
    fn a_public_call_to_the_instance_registry_is_refused() {
        assert_dispatchable(
            call(CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS, SELECTOR, true),
            THIS,
            LEDGER,
        );
    }

    #[test]
    fn publishing_an_instance_is_dispatchable() {
        assert_dispatchable(
            call(CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS, SELECTOR, false),
            THIS,
            LEDGER,
        );
    }

    #[test(should_fail_with = "sponsored calls must not hide msg_sender")]
    fn a_call_that_hides_its_sender_is_refused() {
        let mut hidden = call(OTHER, SELECTOR, false);
        hidden.hide_msg_sender = true;
        assert_dispatchable(hidden, THIS, LEDGER);
    }
}
