use crate::PrivateCallChain;
use aztec::test::helpers::test_environment::TestEnvironment;

/// Three depths, none of them known to the circuit: 1, 4 + 3 + 2 + 1, and 9 down to 1.
#[test]
unconstrained fn a_private_function_calls_itself_to_a_witness_depth() {
    let mut env = TestEnvironment::new();
    let caller = env.create_light_account();
    let addr = env.deploy("PrivateCallChain").without_initializer();
    let c = PrivateCallChain::at(addr);

    assert_eq(env.call_private(caller, c.chain(1)), 1, "depth 1");
    assert_eq(env.call_private(caller, c.chain(4)), 10, "depth 4");
    assert_eq(env.call_private(caller, c.chain(9)), 45, "depth 9");
}
