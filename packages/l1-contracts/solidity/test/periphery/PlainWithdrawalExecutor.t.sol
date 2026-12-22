// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {TestERC20} from "@aztec/mock/TestERC20.sol";
import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {PlainWithdrawalExecutor} from "@periphery/PlainWithdrawalExecutor.sol";
import {IExecutor} from "@core/interfaces/IExecutor.sol";
import {Errors} from "@periphery/Errors.sol";

contract PlainWithdrawalExecutorTest is Test {
  TestERC20 internal asset;
  PlainWithdrawalExecutor internal executor;
  address internal constant PORTAL = address(0xA11CE);
  address internal constant RECIPIENT = address(0xBEEF);
  address internal constant TIP_RECIPIENT = address(0xCAFE);
  address internal constant BENEFICIARY = address(0xFEE);

  IExecutor.Flow internal constant WITHDRAWAL = IExecutor.Flow.Withdrawal;

  function setUp() external {
    asset = new TestERC20("Test", "TST", address(this));
    _mockPortal(PORTAL, address(asset));
    executor = new PlainWithdrawalExecutor(PORTAL, 0, address(0));
  }

  function testExecutesCanonicalPayload() external {
    asset.mint(address(executor), 10 ether);
    vm.prank(PORTAL);
    executor.execute(WITHDRAWAL, 10 ether, abi.encode(RECIPIENT, 3 ether), abi.encodePacked(TIP_RECIPIENT));
    assertEq(asset.balanceOf(RECIPIENT), 7 ether);
    assertEq(asset.balanceOf(TIP_RECIPIENT), 3 ether);
  }

  function testPreservesDonation() external {
    asset.mint(address(executor), 12 ether);
    vm.prank(PORTAL);
    executor.execute(WITHDRAWAL, 10 ether, abi.encode(RECIPIENT, 0), abi.encodePacked(address(0)));
    assertEq(asset.balanceOf(address(executor)), 2 ether);
  }

  function testRejectsNonCanonicalUserPayload() external {
    vm.prank(PORTAL);
    vm.expectRevert(Errors.PlainWithdrawalExecutor__InvalidUserPayload.selector);
    executor.execute(WITHDRAWAL, 1 ether, hex"00", abi.encodePacked(address(0)));
  }

  function testRejectsDirtyAddressPadding() external {
    bytes memory userPayload = abi.encode(bytes32(uint256(uint160(RECIPIENT)) | (uint256(1) << 160)), uint256(0));
    vm.prank(PORTAL);
    vm.expectRevert(Errors.PlainWithdrawalExecutor__InvalidUserPayload.selector);
    executor.execute(WITHDRAWAL, 1 ether, userPayload, abi.encodePacked(address(0)));
  }

  function testRejectsNonCanonicalRelayerPayload() external {
    vm.prank(PORTAL);
    vm.expectRevert(Errors.PlainWithdrawalExecutor__InvalidRelayerPayload.selector);
    executor.execute(WITHDRAWAL, 1 ether, abi.encode(RECIPIENT, 0), abi.encodePacked(TIP_RECIPIENT, RECIPIENT));
  }

  function testRejectsTipWithoutRecipient() external {
    asset.mint(address(executor), 10 ether);
    vm.prank(PORTAL);
    vm.expectRevert(Errors.PlainWithdrawalExecutor__ZeroTipRecipient.selector);
    executor.execute(WITHDRAWAL, 10 ether, abi.encode(RECIPIENT, 1 ether), abi.encodePacked(address(0)));
  }

  function testPaysTheWholeAmountWithoutATipRecipient() external {
    asset.mint(address(executor), 10 ether);
    vm.prank(PORTAL);
    executor.execute(WITHDRAWAL, 10 ether, abi.encode(RECIPIENT, 0), abi.encodePacked(address(0)));
    assertEq(asset.balanceOf(RECIPIENT), 10 ether);
  }

  function testPaysTheFeeBeforeTheTipAndTheRecipient() external {
    PlainWithdrawalExecutor charging = new PlainWithdrawalExecutor(PORTAL, 1 ether, BENEFICIARY);
    asset.mint(address(charging), 10 ether);
    vm.prank(PORTAL);
    charging.execute(WITHDRAWAL, 10 ether, abi.encode(RECIPIENT, 3 ether), abi.encodePacked(TIP_RECIPIENT));
    assertEq(asset.balanceOf(BENEFICIARY), 1 ether);
    assertEq(asset.balanceOf(TIP_RECIPIENT), 3 ether);
    assertEq(asset.balanceOf(RECIPIENT), 6 ether);
  }

  function testRejectsATipAboveTheAmountAfterTheFee() external {
    PlainWithdrawalExecutor charging = new PlainWithdrawalExecutor(PORTAL, 1 ether, BENEFICIARY);
    asset.mint(address(charging), 10 ether);
    vm.prank(PORTAL);
    vm.expectRevert(Errors.PlainWithdrawalExecutor__RelayerTipExceedsAmount.selector);
    charging.execute(WITHDRAWAL, 10 ether, abi.encode(RECIPIENT, 9.5 ether), abi.encodePacked(TIP_RECIPIENT));
  }

  function _mockPortal(address _portal, address _underlying) private {
    vm.etch(_portal, hex"00");
    vm.mockCall(_portal, abi.encodeWithSelector(IOxidePortal.UNDERLYING.selector), abi.encode(_underlying));
  }
}
