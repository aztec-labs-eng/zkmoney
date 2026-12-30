// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {TestERC20} from "@aztec/mock/TestERC20.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {NATIVE_ETH} from "@periphery/MainnetAddresses.sol";
import {RecoveryAuthLib} from "@periphery/RecoveryAuthLib.sol";
import {RecoveryCommitmentLib} from "@periphery/RecoveryCommitmentLib.sol";
import {RecoveryEscrow} from "@periphery/RecoveryEscrow.sol";
import {RecoveryEscrowFactory} from "@periphery/RecoveryEscrowFactory.sol";
import {EscrowRecoveryTestBase, NonPayableRecipient} from "@test/periphery/EscrowRecoveryTestBase.sol";

contract RecoveryEscrowFactoryTest is EscrowRecoveryTestBase {
  uint256 internal constant AMOUNT = 2500e6;

  TestERC20 internal token;
  RecoveryEscrowFactory internal factory;
  address internal escrow;
  address internal target = makeAddr("recovery-target");
  uint256 internal deadline;

  function setUp() public override {
    super.setUp();

    token = new TestERC20("USDC", "USDC", address(this));
    factory = new RecoveryEscrowFactory();
    escrow = factory.escrowOf(RecoveryCommitmentLib.deriveRecoveryCommitment(RECOVERY_SALT, address(account)));
    deadline = block.timestamp + 1 hours;
  }

  function test_RecoverSendsTheRefundToTheTarget() external {
    token.mint(escrow, AMOUNT);
    assertEq(escrow.code.length, 0);

    bytes memory signature = _signRecover(target, address(token), deadline);
    vm.expectEmit(true, true, true, true, escrow);
    emit RecoveryEscrow.EscrowRecovered(address(token), target, AMOUNT);
    _recover(RECOVERY_SALT, address(account), signature, target);

    assertEq(token.balanceOf(target), AMOUNT);
    assertEq(token.balanceOf(escrow), 0);
  }

  function test_RecoverTakesALaterRefundFromADeployedEscrow() external {
    token.mint(escrow, AMOUNT);
    bytes memory signature = _signRecover(target, address(token), deadline);
    _recover(RECOVERY_SALT, address(account), signature, target);

    vm.expectRevert(RecoveryEscrow.RecoveryEscrow__EmptyBalance.selector);
    _recover(RECOVERY_SALT, address(account), signature, target);

    token.mint(escrow, AMOUNT);
    _recover(RECOVERY_SALT, address(account), signature, target);
    assertEq(token.balanceOf(target), 2 * AMOUNT);
  }

  function test_RecoverSendsETHToTheTargetBeforeAndAfterTheEscrowIsDeployed() external {
    bytes memory signature = _signRecover(target, NATIVE_ETH, deadline);
    for (uint256 i = 1; i <= 2; i++) {
      (bool refunded,) = escrow.call{value: 1 ether}("");
      assertTrue(refunded);

      vm.expectEmit(true, true, true, true, escrow);
      emit RecoveryEscrow.EscrowRecovered(NATIVE_ETH, target, 1 ether);
      factory.recover(RECOVERY_SALT, address(account), signature, target, NATIVE_ETH, deadline);

      assertEq(target.balance, i * 1 ether);
      assertEq(escrow.balance, 0);
    }

    vm.expectRevert(RecoveryEscrow.RecoveryEscrow__EmptyBalance.selector);
    factory.recover(RECOVERY_SALT, address(account), signature, target, NATIVE_ETH, deadline);
  }

  function test_RecoverKeepsETHThatTheTargetRefuses() external {
    vm.deal(escrow, 1 ether);
    address refuses = address(new NonPayableRecipient());
    bytes memory signature = _signRecover(refuses, NATIVE_ETH, deadline);

    vm.expectRevert(RecoveryEscrow.RecoveryEscrow__EthTransferFailed.selector);
    factory.recover(RECOVERY_SALT, address(account), signature, refuses, NATIVE_ETH, deadline);
    assertEq(escrow.balance, 1 ether);
  }

  function test_RecoverAcceptsAnEOAsPersonalSign() external {
    (address eoa, uint256 key) = makeAddrAndKey("eoa");
    address eoaEscrow = factory.escrowOf(RecoveryCommitmentLib.deriveRecoveryCommitment(RECOVERY_SALT, eoa));
    token.mint(eoaEscrow, AMOUNT);
    bytes32 digest = keccak256(abi.encode(eoaEscrow, block.chainid, target, address(token), deadline));
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, MessageHashUtils.toEthSignedMessageHash(digest));

    _recover(RECOVERY_SALT, eoa, abi.encodePacked(r, s, v), target);
    assertEq(token.balanceOf(target), AMOUNT);
  }

  function test_RecoverRejectsWhatTheOwnerDidNotSign() external {
    token.mint(escrow, AMOUNT);
    bytes memory signature = _signRecover(target, address(token), deadline);

    vm.expectRevert(RecoveryAuthLib.RecoveryAuthLib__InvalidSignature.selector);
    _recover(RECOVERY_SALT, address(account), signature, makeAddr("thief"));

    vm.expectRevert(RecoveryAuthLib.RecoveryAuthLib__InvalidSignature.selector);
    _recover(keccak256("another-salt"), address(account), signature, target);

    vm.expectRevert(RecoveryAuthLib.RecoveryAuthLib__InvalidSignature.selector);
    factory.recover(RECOVERY_SALT, address(account), signature, target, address(token), deadline + 1);

    TestERC20 other = new TestERC20("USDT", "USDT", address(this));
    vm.expectRevert(RecoveryAuthLib.RecoveryAuthLib__InvalidSignature.selector);
    factory.recover(RECOVERY_SALT, address(account), signature, target, address(other), deadline);

    assertEq(token.balanceOf(escrow), AMOUNT);
  }

  function test_RecoverRejectsAnExpiredSignature() external {
    token.mint(escrow, AMOUNT);
    bytes memory signature = _signRecover(target, address(token), deadline);

    vm.warp(deadline + 1);
    vm.expectRevert(abi.encodeWithSelector(RecoveryAuthLib.RecoveryAuthLib__RecoveryExpired.selector, deadline));
    _recover(RECOVERY_SALT, address(account), signature, target);
  }

  function test_OnlyTheFactoryRecoversFromAnEscrow() external {
    token.mint(escrow, AMOUNT);
    _recover(RECOVERY_SALT, address(account), _signRecover(target, address(token), deadline), target);
    token.mint(escrow, AMOUNT);

    vm.expectRevert(RecoveryEscrow.RecoveryEscrow__NotFactory.selector);
    RecoveryEscrow(payable(escrow)).recover(address(token), address(this));
  }

  // solhint-disable-next-line oxide/no-comments
  // The vector of `predictRecoveryEscrow` in src/recovery_escrow.test.ts.
  function test_EscrowOfMatchesTheClient() external {
    vm.prank(address(0xf4c7));
    RecoveryEscrowFactory deployed = new RecoveryEscrowFactory();
    assertEq(address(deployed), 0x2Be188F65e8A8115c87C7AD4BAe792B842D7e7C1);
    assertEq(deployed.escrowOf(bytes32(uint256(0xc0))), 0x6044FdC7273018663ae54931275ce98BFCfD31C3);
  }

  function _signRecover(address _target, address _token, uint256 _deadline) internal view returns (bytes memory) {
    return _sign(passkey, keccak256(abi.encode(escrow, block.chainid, _target, _token, _deadline)));
  }

  function _recover(bytes32 _salt, address _account, bytes memory _signature, address _target) internal {
    factory.recover(_salt, _account, _signature, _target, address(token), deadline);
  }
}
