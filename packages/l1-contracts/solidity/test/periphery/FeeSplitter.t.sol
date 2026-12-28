// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IRollup} from "@aztec/core/interfaces/IRollup.sol";
import {OxideConstants} from "@generated/OxideConstants.gen.sol";
import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {Errors} from "@periphery/Errors.sol";
import {FeeSplitter} from "@periphery/FeeSplitter.sol";
import {IRelayVault} from "@periphery/interfaces/IRelayVault.sol";
import {FPCFunderBase} from "./FPCFunderDAI.t.sol";

contract MockRelayVault is IRelayVault {
  IRollup public immutable ROLLUP;
  bytes32 public lastApp;

  constructor(IRollup _rollup) {
    ROLLUP = _rollup;
  }

  function deposit(bytes32 _app, uint256 _amount) external {
    require(ROLLUP.getFeeAsset().transferFrom(msg.sender, address(this), _amount), "transfer failed");
    lastApp = _app;
  }
}

contract FeeSplitterTest is FPCFunderBase {
  MockRelayVault internal vault;

  function setUp() public override {
    super.setUp();
    vault = new MockRelayVault(IRollup(address(rollup)));
  }

  function test_constructor_revertsOnAZeroFpc() external {
    vm.expectRevert(Errors.FeeSplitter__ZeroFpc.selector);
    new FeeSplitter(vault, bytes32(0), 8000);
  }

  function test_constructor_revertsAboveTheWholeBalance() external {
    vm.expectRevert(abi.encodeWithSelector(Errors.FeeSplitter__RelayBpsTooHigh.selector, 10_001));
    new FeeSplitter(vault, BENEFICIARY, 10_001);
  }

  function test_split_paysTheRelayBalanceAndTheFeeJuiceOfTheFpc() external {
    FeeSplitter feeSplitter = new FeeSplitter(vault, BENEFICIARY, 8000);
    feeAsset.mint(address(feeSplitter), 1000e18);

    vm.expectEmit(address(feeSplitter));
    emit FeeSplitter.Split(200e18, 800e18);
    vm.prank(makeAddr("anyone"));
    feeSplitter.split();

    assertEq(IERC20(FEE_ASSET).balanceOf(address(vault)), 800e18);
    assertEq(IERC20(FEE_ASSET).balanceOf(address(feeJuicePortal)), 200e18);
    assertEq(vault.lastApp(), BENEFICIARY);
    assertEq(feeJuicePortal.lastTo(), BENEFICIARY);
    assertEq(feeJuicePortal.lastSecretHash(), OxideConstants.PORTAL_CONSTANT_SECRET_HASH);
  }

  function testFuzz_split_leavesNothing(uint256 _balance, uint256 _relayBps) external {
    _balance = bound(_balance, 0, type(uint128).max);
    FeeSplitter feeSplitter = new FeeSplitter(vault, BENEFICIARY, bound(_relayBps, 0, 10_000));
    feeAsset.mint(address(feeSplitter), _balance);

    feeSplitter.split();

    assertEq(feeAsset.balanceOf(address(feeSplitter)), 0);
    assertEq(feeAsset.balanceOf(address(vault)) + feeAsset.balanceOf(address(feeJuicePortal)), _balance);
  }
}
