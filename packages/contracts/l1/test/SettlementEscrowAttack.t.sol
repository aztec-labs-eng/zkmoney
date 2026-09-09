// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IUniversalRouter} from "@uniswap/universal-router/contracts/interfaces/IUniversalRouter.sol";
import {SettlementEscrow} from "../src/SettlementEscrow.sol";
import {SettlementEscrowFactory} from "../src/SettlementEscrowFactory.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockUniversalRouter} from "./mocks/MockUniversalRouter.sol";

/// @notice Adversarial probes against the money path. Nothing here is a fixture for the shipped suite.
contract SettlementEscrowAttackTest is Test {
  MockERC20 internal dai;
  MockERC20 internal usdc;
  MockUniversalRouter internal router;
  SettlementEscrowFactory internal factory;

  address internal payee;
  address internal payer;
  address internal searcher;

  uint256 internal constant EXACT_OUTPUT = 287_850_000;
  uint256 internal constant QUOTED_INPUT = 287.85e18;
  uint256 internal constant MAX_INPUT = 289.28925e18; // +50 bps, the router default
  uint64 internal constant DEADLINE = 1_800_000_000;
  bytes32 internal constant COMMITMENT = bytes32(uint256(0xc0ffee));

  function setUp() public {
    payee = makeAddr("payee");
    payer = makeAddr("payer");
    searcher = makeAddr("searcher");
    dai = new MockERC20("Dai", "DAI", 18);
    usdc = new MockERC20("USD Coin", "USDC", 6);
    router = new MockUniversalRouter();
    router.setInputPerOutputWad(1e30); // 1 USDC unit costs 1e12 DAI units -> 287.85 DAI
    factory = new SettlementEscrowFactory(IERC20(address(dai)), address(usdc), IUniversalRouter(address(router)));
    vm.warp(DEADLINE - 1 hours);
  }

  function _terms(address _refundTo, uint256 _tip) internal view returns (SettlementEscrow.Terms memory) {
    return SettlementEscrow.Terms({
      payee: payee,
      outputToken: address(usdc),
      exactOutput: EXACT_OUTPUT,
      maxInput: MAX_INPUT,
      refundTo: _refundTo,
      deadline: DEADLINE,
      relayerTip: _tip,
      commitment: COMMITMENT
    });
  }

  // ---------------------------------------------------------------- A. the buffer is not the payer's

  /// The only slippage bound the swap carries is `maxInput`, and any stranger picks the block. Push the price to the
  /// ceiling and the "unspent input refunds to the payer" promise pays the payer nothing.
  function test_ATTACK_theWholeBufferIsExtractableByWhoeverCallsSettle() public {
    SettlementEscrow.Terms memory t = _terms(payer, 0);
    address escrow = factory.predictEscrowAddress(t);
    dai.mint(escrow, MAX_INPUT);

    // A sandwich moves the pool to exactly the payer's ceiling before settle lands in the same block.
    router.setInputPerOutputWad((MAX_INPUT * 1e18) / EXACT_OUTPUT);

    vm.prank(searcher);
    factory.settle(t);

    emit log_named_uint("payee received (USDC units)", usdc.balanceOf(payee));
    emit log_named_uint("payer refunded (DAI wei) ", dai.balanceOf(payer));
    emit log_named_uint("buffer the payer expected back", MAX_INPUT - QUOTED_INPUT);

    assertEq(usdc.balanceOf(payee), EXACT_OUTPUT, "payee is still paid exactly");
    assertEq(dai.balanceOf(payer), 0, "and the entire approved buffer went to the market");
  }

  // ------------------------------------------------------- B. an unvalidated refundTo strands the money

  /// `Terms.refundTo` is never checked, on either side of the seam. `buildSettlementQuote` only rejects an EMPTY
  /// string, and the escrow only requires the address be fixed in its own preimage — not that it can receive.
  function test_ATTACK_refundToZeroStrandsEveryUnitForever() public {
    SettlementEscrow.Terms memory t = _terms(address(0), 0);
    address escrow = factory.predictEscrowAddress(t);
    dai.mint(escrow, MAX_INPUT);

    // settle: the swap runs, the payee is paid, and the residue transfer to address(0) reverts the whole thing.
    vm.prank(searcher);
    vm.expectRevert();
    factory.settle(t);

    // refund: same transfer, same revert. Both exits are closed.
    vm.warp(DEADLINE + 1);
    vm.prank(payer);
    vm.expectRevert();
    factory.refund(t);

    vm.prank(searcher);
    vm.expectRevert();
    factory.refund(t);

    emit log_named_uint("stranded at the escrow (DAI wei)", dai.balanceOf(escrow));
    assertEq(dai.balanceOf(escrow), MAX_INPUT, "neither exit can move it");
  }

  /// The same terms with a live refundTo settle fine, so the stranding is the address, not the flow.
  function test_controlSameTermsWithALiveRefundToSettle() public {
    SettlementEscrow.Terms memory t = _terms(payer, 0);
    address escrow = factory.predictEscrowAddress(t);
    dai.mint(escrow, MAX_INPUT);
    vm.prank(searcher);
    factory.settle(t);
    assertEq(usdc.balanceOf(payee), EXACT_OUTPUT);
    assertGt(dai.balanceOf(payer), 0);
    assertEq(dai.balanceOf(escrow), 0);
  }

  // ------------------------------------------------------------ C. a stranger takes a whole partial funding

  /// The refund tip is capped at the balance, not at a dust threshold. Any funding leg that delivers less than
  /// `relayerTip` is taken in full by whoever calls refund first, and the payer gets nothing.
  function test_ATTACK_aPartialFundingIsTakenWholeByAStranger() public {
    uint256 tip = 5e18;
    SettlementEscrow.Terms memory t = _terms(payer, tip);
    address escrow = factory.predictEscrowAddress(t);
    dai.mint(escrow, tip - 1); // a funding leg that delivered just under the tip

    vm.warp(DEADLINE + 1);
    vm.prank(searcher);
    factory.refund(t);

    emit log_named_uint("stranger took (DAI wei)", dai.balanceOf(searcher));
    emit log_named_uint("payer got back (DAI wei)", dai.balanceOf(payer));
    assertEq(dai.balanceOf(searcher), tip - 1);
    assertEq(dai.balanceOf(payer), 0);
  }

  // --------------------------------------------------------------------- D. reentrancy through rescue

  function test_rescueReentrancyCannotDoubleSettleOrRedirect() public {
    SettlementEscrow.Terms memory t = _terms(payer, 0);
    address escrow = factory.predictEscrowAddress(t);
    dai.mint(escrow, MAX_INPUT);

    ReenteringToken evil = new ReenteringToken(factory, t);
    evil.mintTo(escrow, 1e18);

    vm.prank(searcher);
    factory.rescue(t, IERC20(address(evil)));

    emit log_named_uint("reentrant settle attempts", evil.attempts());
    emit log_named_uint("payee USDC after", usdc.balanceOf(payee));
    assertEq(usdc.balanceOf(payee), EXACT_OUTPUT, "the reentrant settle paid the invoice exactly once");
    assertEq(dai.balanceOf(escrow), 0);
  }
}

/// @dev A "token" whose transfer reenters the factory.
contract ReenteringToken {
  SettlementEscrowFactory private immutable FACTORY;
  SettlementEscrow.Terms private terms;
  mapping(address => uint256) public balanceOf;
  uint256 public attempts;

  constructor(SettlementEscrowFactory _factory, SettlementEscrow.Terms memory _terms) {
    FACTORY = _factory;
    terms = _terms;
  }

  function mintTo(address _to, uint256 _amount) external {
    balanceOf[_to] += _amount;
  }

  function transfer(address _to, uint256 _amount) external returns (bool) {
    balanceOf[msg.sender] -= _amount;
    balanceOf[_to] += _amount;
    attempts++;
    if (attempts == 1) {
      try FACTORY.settle(terms) {} catch {}
      try FACTORY.settle(terms) {} catch {}
    }
    return true;
  }
}
