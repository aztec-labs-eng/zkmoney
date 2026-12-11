// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {DAI, USDT} from "@periphery/MainnetAddresses.sol";
import {FlexibleSIPAFixture, Vm7702} from "@test/flexible-sipa/FlexibleSIPAFixture.sol";
import {ReadableDelegatedSIPA, SIPAAction, SIPACall} from "@test/flexible-sipa/ReadableDelegatedSIPA.sol";

abstract contract ReadableDelegatedSIPAFixture is FlexibleSIPAFixture {
  ReadableDelegatedSIPA internal readableImplementation;

  function setUp() public virtual override {
    super.setUp();
    readableImplementation = new ReadableDelegatedSIPA();
  }

  function _variantContracts() internal view virtual override returns (address[] memory contracts) {
    contracts = new address[](1);
    contracts[0] = address(readableImplementation);
  }

  function _readableFixedDepositAction(uint256 _balance) internal view returns (SIPAAction memory action) {
    uint256 bridged = _balance - FEE - TIP;
    action.deadline = block.timestamp + 1 hours;
    action.calls = new SIPACall[](4);
    action.calls[0] = SIPACall(address(DAI), 0, false, abi.encodeCall(IERC20.transfer, (feeJar, FEE)));
    action.calls[1] = SIPACall(address(DAI), 0, false, abi.encodeCall(IERC20.transfer, (sweeper, TIP)));
    action.calls[2] = SIPACall(address(DAI), 0, false, abi.encodeCall(IERC20.approve, (address(portal), bridged)));
    action.calls[3] = SIPACall(address(portal), 0, false, abi.encodeCall(portal.deposit, (RECIPIENT, bridged)));
  }

  function _readableAction(address[] memory _targets, bytes[] memory _data, bool[] memory _delegates)
    internal
    view
    returns (SIPAAction memory action)
  {
    action.deadline = block.timestamp + 1 hours;
    action.calls = new SIPACall[](_targets.length);
    for (uint256 i = 0; i < _targets.length; i++) {
      action.calls[i] = SIPACall(_targets[i], 0, _delegates[i], _data[i]);
    }
  }

  function _readableDigest(SIPAAction memory _action) internal view returns (bytes32) {
    return keccak256(abi.encode(block.chainid, sipaKey, keccak256(abi.encode(_action))));
  }

  function _readableSweep(SIPAAction memory _action, bool _delegate) internal {
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(sipaKeyPk, _readableDigest(_action));
    if (_delegate) {
      Vm7702(address(vm)).signAndAttachDelegation(address(readableImplementation), sipaKeyPk);
    }
    vm.prank(sweeper, sweeper);
    ReadableDelegatedSIPA(payable(sipaKey)).execute(_action, abi.encodePacked(r, s, v));
  }
}

/// forge-config: default.isolate = true
contract ReadableDelegatedSIPAForkTest is ReadableDelegatedSIPAFixture {
  function test_FirstSweep_FixedAmounts() external {
    _dealDai(sipaKey, DEPOSIT);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));

    _cool(sipaKey);
    _readableSweep(_readableFixedDepositAction(DEPOSIT), true);
    console2.log("readable first sweep gas (without the authorization)", _txGas());

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalBefore, DEPOSIT - FEE - TIP, "portal credit");
    assertEq(DAI_TOKEN.balanceOf(feeJar), 1 + FEE, "fee");
    assertEq(DAI_TOKEN.balanceOf(sweeper), 1 + TIP, "tip");
    assertEq(DAI_TOKEN.balanceOf(sipaKey), 0, "the address is empty");
    assertEq(sipaKey.code, abi.encodePacked(hex"ef0100", address(readableImplementation)), "the delegation stays");
  }

  function test_Resweep_FixedAmounts() external {
    _dealDai(sipaKey, DEPOSIT);
    _readableSweep(_readableFixedDepositAction(DEPOSIT), true);
    uint256 portalAfterFirst = DAI_TOKEN.balanceOf(address(portal));

    _nextBlock();
    _dealDai(sipaKey, 40 ether);
    _cool(sipaKey);
    _readableSweep(_readableFixedDepositAction(40 ether), false);
    console2.log("readable resweep gas", _txGas());

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalAfterFirst, 40 ether - FEE - TIP, "second credit");
  }

  function test_FirstSweep_Delegatecall() external {
    _dealDai(sipaKey, DEPOSIT);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));
    (address[] memory targets, bytes[] memory data, bool[] memory delegates) = _daiDepositCalls();

    _cool(sipaKey);
    _readableSweep(_readableAction(targets, data, delegates), true);
    console2.log("readable first sweep with a delegatecall gas (without the authorization)", _txGas());

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalBefore, DEPOSIT - FEE - TIP, "portal credit");
    assertEq(DAI_TOKEN.balanceOf(sipaKey), 0, "the address is empty");
  }

  function test_UsdtFirstSweep() external {
    deal(address(USDT), sipaKey, USDT_DEPOSIT);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));
    (address[] memory targets, bytes[] memory data, bool[] memory delegates) = _usdtDepositCalls();

    _cool(sipaKey);
    _readableSweep(_readableAction(targets, data, delegates), true);
    console2.log("readable usdt first sweep gas (without the authorization)", _txGas());

    _assertUsdtSwept(sipaKey, portalBefore);
  }

  function test_AnotherKey_CannotSweep() external {
    _dealDai(sipaKey, DEPOSIT);
    _readableSweep(_readableFixedDepositAction(50 ether), true);
    SIPAAction memory action = _readableFixedDepositAction(50 ether);
    (address otherKey, uint256 otherPk) = makeAddrAndKey("otherKey");
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(otherPk, _readableDigest(action));

    vm.prank(sweeper, sweeper);
    vm.expectRevert(abi.encodeWithSelector(ReadableDelegatedSIPA.NotTheKey.selector, otherKey));
    ReadableDelegatedSIPA(payable(sipaKey)).execute(action, abi.encodePacked(r, s, v));
  }

  function test_ATargetWithoutCode_Reverts() external {
    _dealDai(sipaKey, DEPOSIT);
    SIPAAction memory action;
    action.deadline = block.timestamp + 1 hours;
    action.calls = new SIPACall[](1);
    action.calls[0] = SIPACall(makeAddr("noCode"), 0, true, abi.encodeWithSignature("anything()"));
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(sipaKeyPk, _readableDigest(action));

    Vm7702(address(vm)).signAndAttachDelegation(address(readableImplementation), sipaKeyPk);
    vm.prank(sweeper, sweeper);
    vm.expectRevert();
    ReadableDelegatedSIPA(payable(sipaKey)).execute(action, abi.encodePacked(r, s, v));
  }
}
