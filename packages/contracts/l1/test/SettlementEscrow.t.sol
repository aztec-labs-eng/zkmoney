// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IUniversalRouter} from "@uniswap/universal-router/contracts/interfaces/IUniversalRouter.sol";
import {SettlementEscrow} from "../src/SettlementEscrow.sol";
import {SettlementEscrowFactory} from "../src/SettlementEscrowFactory.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockUniversalRouter} from "./mocks/MockUniversalRouter.sol";

/// @notice The invoice under test throughout: nordwind.example, USD 312.40, settled in USDC.
contract SettlementEscrowTest is Test {
  MockERC20 internal dai;
  MockERC20 internal usdc;
  MockUniversalRouter internal router;
  SettlementEscrowFactory internal factory;

  address internal payee;
  address internal payer;
  address internal keeper;

  uint256 internal constant EXACT_OUTPUT = 312_400_000;
  uint256 internal constant QUOTED_INPUT = 312.40e18;
  uint256 internal constant MAX_INPUT = 315.524e18;
  uint256 internal constant TIP = 1e18;
  uint64 internal constant DEADLINE = 1_800_000_000;
  bytes32 internal constant COMMITMENT = 0x06514bd597e232d739a7790fbd2aaa56a7b981c413074e6fd0a4f5264cf169e6;

  function setUp() public {
    payee = makeAddr("payee");
    payer = makeAddr("payer");
    keeper = makeAddr("keeper");
    dai = new MockERC20("Dai", "DAI", 18);
    usdc = new MockERC20("USD Coin", "USDC", 6);
    router = new MockUniversalRouter();
    router.setInputPerOutputWad(1e30);
    factory = new SettlementEscrowFactory(IERC20(address(dai)), address(usdc), IUniversalRouter(address(router)));
    vm.warp(DEADLINE - 1 hours);
  }

  function _terms() internal view returns (SettlementEscrow.Terms memory) {
    return SettlementEscrow.Terms({
      payee: payee,
      outputToken: address(usdc),
      exactOutput: EXACT_OUTPUT,
      maxInput: MAX_INPUT,
      refundTo: payer,
      deadline: DEADLINE,
      relayerTip: TIP,
      commitment: COMMITMENT
    });
  }

  function _fund(uint256 _amount) internal returns (address escrow) {
    escrow = factory.predictEscrowAddress(_terms());
    dai.mint(escrow, _amount);
  }

  function test_settlePaysTheInvoicedAmountExactly() public {
    address escrow = _fund(MAX_INPUT + TIP);

    vm.prank(keeper);
    factory.settle(_terms());

    assertEq(usdc.balanceOf(payee), EXACT_OUTPUT, "payee is paid to the unit");
    assertEq(dai.balanceOf(payer), MAX_INPUT - QUOTED_INPUT, "unspent input goes back to the payer");
    assertEq(dai.balanceOf(keeper), TIP, "the caller is tipped");
    assertEq(dai.balanceOf(escrow), 0, "the escrow is emptied");
    assertTrue(SettlementEscrow(escrow).settled());
  }

  /// @dev The whole point: the payee's figure does not move when the price does.
  function test_settleIsExactOutputNotExactInput() public {
    router.setInputPerOutputWad(1.005e30);
    _fund(MAX_INPUT + TIP);

    vm.prank(keeper);
    factory.settle(_terms());

    assertEq(usdc.balanceOf(payee), EXACT_OUTPUT, "output is fixed");
    assertEq(dai.balanceOf(payer), MAX_INPUT - 313.962e18, "the price moved on the input side");
  }

  function test_overfundingIsReturnedToThePayer() public {
    _fund(MAX_INPUT + TIP + 5e18);

    vm.prank(keeper);
    factory.settle(_terms());

    assertEq(dai.balanceOf(payer), MAX_INPUT - QUOTED_INPUT + 5e18);
  }

  function test_settleRevertsWhenTheMarketMovesPastMaxInput() public {
    router.setInputPerOutputWad(1.02e30);
    address escrow = _fund(MAX_INPUT + TIP);

    vm.prank(keeper);
    vm.expectRevert(MockUniversalRouter.MockRouter__V3TooMuchRequested.selector);
    factory.settle(_terms());

    // Nothing moved and nothing latched: the same escrow settles when the price comes back.
    assertEq(dai.balanceOf(escrow), MAX_INPUT + TIP);
    assertEq(escrow.code.length, 0, "a failed settle leaves no trace");

    router.setInputPerOutputWad(1e30);
    vm.prank(keeper);
    factory.settle(_terms());
    assertEq(usdc.balanceOf(payee), EXACT_OUTPUT);
  }

  function test_aDeadPoolLeavesTheMoneyRecoverable() public {
    router.setDeadPool(true);
    address escrow = _fund(MAX_INPUT + TIP);

    vm.prank(keeper);
    vm.expectRevert(MockUniversalRouter.MockRouter__DeadPool.selector);
    factory.settle(_terms());

    vm.warp(DEADLINE + 1);
    vm.prank(keeper);
    factory.refund(_terms());

    assertEq(dai.balanceOf(payer), MAX_INPUT);
    assertEq(dai.balanceOf(keeper), TIP);
    assertEq(dai.balanceOf(escrow), 0);
  }

  function test_settleRevertsAfterTheDeadline() public {
    _fund(MAX_INPUT + TIP);
    vm.warp(DEADLINE + 1);

    vm.prank(keeper);
    vm.expectRevert(abi.encodeWithSelector(SettlementEscrow.SettlementEscrow__QuoteExpired.selector, DEADLINE));
    factory.settle(_terms());
  }

  function test_settleRevertsWhenUnderfunded() public {
    _fund(MAX_INPUT);

    vm.prank(keeper);
    vm.expectRevert(
      abi.encodeWithSelector(SettlementEscrow.SettlementEscrow__Underfunded.selector, MAX_INPUT, MAX_INPUT + TIP)
    );
    factory.settle(_terms());
  }

  function test_settleHappensOnce() public {
    _fund(MAX_INPUT + TIP);
    vm.prank(keeper);
    factory.settle(_terms());

    _fund(MAX_INPUT + TIP);
    vm.prank(keeper);
    vm.expectRevert(SettlementEscrow.SettlementEscrow__AlreadySettled.selector);
    factory.settle(_terms());
  }

  function test_inputArrivingAfterSettlementIsRefundable() public {
    address escrow = _fund(MAX_INPUT + TIP);
    vm.prank(keeper);
    factory.settle(_terms());

    dai.mint(escrow, 4e18);
    vm.prank(keeper);
    factory.refund(_terms());

    assertEq(dai.balanceOf(escrow), 0, "late input is never stuck");
    assertEq(dai.balanceOf(payer), MAX_INPUT - QUOTED_INPUT + 3e18);
    assertEq(dai.balanceOf(keeper), TIP + TIP);
  }

  function test_refundIsClosedToStrangersBeforeTheDeadline() public {
    _fund(MAX_INPUT + TIP);

    vm.prank(keeper);
    vm.expectRevert(abi.encodeWithSelector(SettlementEscrow.SettlementEscrow__RefundNotOpen.selector, DEADLINE));
    factory.refund(_terms());
  }

  function test_thePayerReclaimsEarlyWithoutTipping() public {
    _fund(MAX_INPUT + TIP);

    vm.prank(payer);
    factory.refund(_terms());

    assertEq(dai.balanceOf(payer), MAX_INPUT + TIP, "the payer tips no one to move their own money");
  }

  function test_refundOfADustFundedEscrowStillEmptiesIt() public {
    address escrow = _fund(TIP / 2);
    vm.warp(DEADLINE + 1);

    vm.prank(keeper);
    factory.refund(_terms());

    assertEq(dai.balanceOf(escrow), 0);
    assertEq(dai.balanceOf(keeper), TIP / 2);
  }

  function test_theAddressBindsEveryTerm() public view {
    address base = factory.predictEscrowAddress(_terms());

    SettlementEscrow.Terms memory redirected = _terms();
    redirected.payee = keeper;
    assertTrue(factory.predictEscrowAddress(redirected) != base, "payee");

    SettlementEscrow.Terms memory inflated = _terms();
    inflated.exactOutput = EXACT_OUTPUT + 1;
    assertTrue(factory.predictEscrowAddress(inflated) != base, "exact output");

    SettlementEscrow.Terms memory uncapped = _terms();
    uncapped.maxInput = MAX_INPUT + 1;
    assertTrue(factory.predictEscrowAddress(uncapped) != base, "max input");

    SettlementEscrow.Terms memory rerouted = _terms();
    rerouted.refundTo = keeper;
    assertTrue(factory.predictEscrowAddress(rerouted) != base, "refund address");

    SettlementEscrow.Terms memory otherToken = _terms();
    otherToken.outputToken = address(dai);
    assertTrue(factory.predictEscrowAddress(otherToken) != base, "output token");

    SettlementEscrow.Terms memory otherInvoice = _terms();
    otherInvoice.commitment = bytes32(uint256(COMMITMENT) + 1);
    assertTrue(factory.predictEscrowAddress(otherInvoice) != base, "invoice commitment");
  }

  function test_anUnsupportedOutputTokenCannotBeSettled() public {
    SettlementEscrow.Terms memory t = _terms();
    t.outputToken = address(dai);
    dai.mint(factory.predictEscrowAddress(t), MAX_INPUT + TIP);

    vm.prank(keeper);
    vm.expectRevert(abi.encodeWithSelector(SettlementEscrow.SettlementEscrow__UnsupportedOutput.selector, address(dai)));
    factory.settle(t);
  }

  function test_aMisdirectedTokenGoesBackToThePayer() public {
    MockERC20 stray = new MockERC20("Stray", "STR", 18);
    address escrow = factory.predictEscrowAddress(_terms());
    stray.mint(escrow, 7e18);

    vm.prank(keeper);
    factory.rescue(_terms(), IERC20(address(stray)));

    assertEq(stray.balanceOf(payer), 7e18);
    assertEq(stray.balanceOf(escrow), 0);
  }

  function test_rescueCannotTouchTheInputToken() public {
    _fund(MAX_INPUT + TIP);

    vm.prank(keeper);
    vm.expectRevert(SettlementEscrow.SettlementEscrow__NotRescuable.selector);
    factory.rescue(_terms(), IERC20(address(dai)));
  }

  function test_theEscrowIsFactoryOnly() public {
    address escrow = _fund(MAX_INPUT + TIP);
    vm.prank(payer);
    factory.refund(_terms());

    vm.prank(keeper);
    vm.expectRevert(SettlementEscrow.SettlementEscrow__NotFactory.selector);
    SettlementEscrow(escrow).settle(keeper);
  }

  function test_theBareImplementationHasNoTerms() public {
    SettlementEscrow implementation = SettlementEscrow(factory.IMPLEMENTATION());

    vm.expectRevert(SettlementEscrow.SettlementEscrow__NotClone.selector);
    implementation.terms();
  }
}
