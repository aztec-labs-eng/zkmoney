// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {DAI, USDT} from "@periphery/MainnetAddresses.sol";
import {FlexibleSIPAFixture, Vm7702} from "@test/flexible-sipa/FlexibleSIPAFixture.sol";
import {Action, Call, CodelessSIPAFactory} from "@test/flexible-sipa/CodelessSIPA.sol";

/// forge-config: default.isolate = true
contract CodelessSIPAForkTest is FlexibleSIPAFixture {
  CodelessSIPAFactory internal codelessFactory;
  CodelessSIPAFactory internal lingeringFactory;
  address internal sipaAddress;

  function setUp() public override {
    super.setUp();
    codelessFactory = new CodelessSIPAFactory(true);
    lingeringFactory = new CodelessSIPAFactory(false);
    sipaAddress = codelessFactory.predict(sipaKey);
  }

  function _variantContracts() internal view virtual override returns (address[] memory contracts) {
    contracts = new address[](1);
    contracts[0] = address(codelessFactory);
  }

  function test_FirstSweep_DepositsAndLeavesNoAccount() external {
    _dealDai(sipaAddress, DEPOSIT);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));

    _sweep(codelessFactory, _depositAction(DEPOSIT));
    _logGas("first sweep");

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalBefore, DEPOSIT - FEE - TIP, "portal credit");
    assertEq(DAI_TOKEN.balanceOf(feeJar), 1 + FEE, "fee");
    assertEq(DAI_TOKEN.balanceOf(sweeper), 1 + TIP, "tip");
    assertEq(DAI_TOKEN.balanceOf(sipaAddress), 0, "sipaAddress is empty");
    assertEq(sipaAddress.code.length, 0, "no code");
    assertEq(vm.getNonce(sipaAddress), 0, "the account is gone");
  }

  function test_Resweep_DeploysAtTheSameAddressAgain() external {
    _dealDai(sipaAddress, DEPOSIT);
    _sweep(codelessFactory, _depositAction(DEPOSIT));
    uint256 portalAfterFirst = DAI_TOKEN.balanceOf(address(portal));

    _dealDai(sipaAddress, 40 ether);
    _sweep(codelessFactory, _depositAction(40 ether));
    _logGas("resweep");

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalAfterFirst, 40 ether - FEE - TIP, "second credit");
    assertEq(DAI_TOKEN.balanceOf(sipaAddress), 0, "sipaAddress is empty");
  }

  function test_WithoutSelfDestruct_TheAddressIsDeadAfterOneSweep() external {
    address lingering = lingeringFactory.predict(sipaKey);
    _dealDai(lingering, DEPOSIT);
    _sweep(lingeringFactory, _depositAction(DEPOSIT));
    assertEq(lingering.code.length, 0, "no code");
    assertEq(vm.getNonce(lingering), 1, "the account stays");

    _dealDai(lingering, 40 ether);
    Action memory action = _depositAction(40 ether);
    bytes memory signature = _sign(lingeringFactory, action);
    vm.prank(sweeper);
    vm.expectRevert();
    lingeringFactory.sweep(action, signature);
    assertEq(DAI_TOKEN.balanceOf(lingering), 40 ether, "the second deposit is stuck");
  }

  function test_TokenWithoutPermit_Sweeps() external {
    deal(address(USDT), sipaAddress, 100e6);
    address target = makeAddr("usdtTarget");
    Call[] memory calls = new Call[](1);
    calls[0] = Call(address(USDT), 0, abi.encodeWithSignature("transfer(address,uint256)", target, 100e6));

    _sweep(codelessFactory, Action(calls, sweeper, block.timestamp + 1 hours, 0));
    _logGas("usdt transfer");

    assertEq(IERC20(address(USDT)).balanceOf(target), 100e6, "usdt moved");
    assertEq(IERC20(address(USDT)).balanceOf(sipaAddress), 0, "sipaAddress is empty");
  }

  function test_Eth_GoesToTheBeneficiary() external {
    vm.deal(sipaAddress, 1 ether);
    address target = makeAddr("ethTarget");

    _sweep(codelessFactory, Action(new Call[](0), target, block.timestamp + 1 hours, 0));

    assertEq(target.balance, 1 ether, "eth moved");
    assertEq(sipaAddress.balance, 0, "sipaAddress is empty");
    assertEq(vm.getNonce(sipaAddress), 0, "the account is gone");
  }

  function test_AnotherKey_CannotSweep() external {
    _dealDai(sipaAddress, DEPOSIT);
    Action memory action = _depositAction(DEPOSIT);
    (address otherKey, uint256 otherPk) = makeAddrAndKey("otherKey");
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(otherPk, codelessFactory.digest(action));
    assertTrue(codelessFactory.predict(otherKey) != sipaAddress, "another key has another address");

    vm.prank(sweeper);
    vm.expectRevert();
    codelessFactory.sweep(action, abi.encodePacked(r, s, v));

    assertEq(DAI_TOKEN.balanceOf(sipaAddress), DEPOSIT, "funds stay");
  }

  function test_AFailedCall_RevertsTheSweepAndKeepsTheFunds() external {
    _dealDai(sipaAddress, DEPOSIT);
    Action memory action = _depositAction(DEPOSIT + 1);
    bytes memory signature = _sign(codelessFactory, action);

    vm.prank(sweeper);
    vm.expectRevert();
    codelessFactory.sweep(action, signature);

    assertEq(DAI_TOKEN.balanceOf(sipaAddress), DEPOSIT, "funds stay");
    assertEq(vm.getNonce(sipaAddress), 0, "no account");
  }

  function test_Compare_FirstSweep() external {
    _dealDai(sipaAddress, DEPOSIT);
    _cool(sipaAddress);
    _sweep(codelessFactory, _depositAction(DEPOSIT));
    console2.log("codeless first sweep gas", _txGas());
  }

  function test_Compare_Resweep() external {
    _dealDai(sipaAddress, DEPOSIT);
    _sweep(codelessFactory, _depositAction(DEPOSIT));

    _nextBlock();
    _dealDai(sipaAddress, 40 ether);
    _cool(sipaAddress);
    _sweep(codelessFactory, _depositAction(40 ether));
    console2.log("codeless resweep gas", _txGas());
  }

  function test_Balance_UsdtFirstSweep() external {
    deal(address(USDT), sipaAddress, USDT_DEPOSIT);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));

    _cool(sipaAddress);
    _sweep(codelessFactory, _usdtDepositAction());
    console2.log("codeless usdt first sweep gas", _txGas());

    _assertUsdtSwept(sipaAddress, portalBefore);
  }

  function test_Balance_SweepsALateTransfer() external {
    _dealDai(sipaAddress, DEPOSIT);
    Action memory action = _balanceDepositAction();
    bytes memory signature = _sign(codelessFactory, action);
    _dealDai(sipaAddress, 7 ether);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));

    vm.prank(sweeper, sweeper);
    codelessFactory.sweep(action, signature);

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalBefore, DEPOSIT + 7 ether - FEE - TIP, "portal credit");
    assertEq(DAI_TOKEN.balanceOf(sipaAddress), 0, "nothing is left");
  }

  function _depositAction(uint256 _balance) internal view returns (Action memory) {
    uint256 bridged = _balance - FEE - TIP;
    Call[] memory calls = new Call[](4);
    calls[0] = Call(address(DAI), 0, abi.encodeCall(IERC20.transfer, (feeJar, FEE)));
    calls[1] = Call(address(DAI), 0, abi.encodeCall(IERC20.transfer, (sweeper, TIP)));
    calls[2] = Call(address(DAI), 0, abi.encodeCall(IERC20.approve, (address(portal), bridged)));
    calls[3] = Call(address(portal), 0, abi.encodeCall(portal.deposit, (RECIPIENT, bridged)));
    return Action(calls, sweeper, block.timestamp + 1 hours, 0);
  }

  function _usdtDepositAction() internal view returns (Action memory) {
    (address[] memory targets, bytes[] memory data, bool[] memory delegates) = _usdtDepositCalls();
    return _structAction(targets, data, delegates);
  }

  function _balanceDepositAction() internal view returns (Action memory) {
    (address[] memory targets, bytes[] memory data, bool[] memory delegates) = _daiDepositCalls();
    return _structAction(targets, data, delegates);
  }

  function _structAction(address[] memory _targets, bytes[] memory _data, bool[] memory _delegates)
    internal
    view
    returns (Action memory action)
  {
    action.calls = new Call[](_targets.length);
    for (uint256 i = 0; i < _targets.length; i++) {
      action.calls[i] = Call(_targets[i], 0, _data[i]);
      if (_delegates[i]) action.delegateMask |= 1 << i;
    }
    action.ethBeneficiary = sweeper;
    action.deadline = block.timestamp + 1 hours;
  }

  function _sign(CodelessSIPAFactory _factory, Action memory _action) internal view returns (bytes memory) {
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(sipaKeyPk, _factory.digest(_action));
    return abi.encodePacked(r, s, v);
  }

  function _sweep(CodelessSIPAFactory _factory, Action memory _action) internal {
    bytes memory signature = _sign(_factory, _action);
    vm.prank(sweeper, sweeper);
    _factory.sweep(_action, signature);
  }

  function _logGas(string memory _label) internal {
    console2.log(_label, "tx gas", _txGas());
  }
}
