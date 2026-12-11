// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {DAI, USDT} from "@periphery/MainnetAddresses.sol";
import {FlexibleSIPAFixture, Vm7702} from "@test/flexible-sipa/FlexibleSIPAFixture.sol";
import {DelegatedSIPA} from "@test/flexible-sipa/DelegatedSIPA.sol";

/// forge-config: default.isolate = true
contract DelegatedSIPAForkTest is FlexibleSIPAFixture {
  DelegatedSIPA internal delegatedImplementation;

  function setUp() public override {
    super.setUp();
    delegatedImplementation = new DelegatedSIPA();
  }

  function _variantContracts() internal view virtual override returns (address[] memory contracts) {
    contracts = new address[](1);
    contracts[0] = address(delegatedImplementation);
  }

  function test_Compare_FirstSweep() external {
    _dealDai(sipaKey, DEPOSIT);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));
    assertEq(sipaKey.code.length, 0, "a plain EOA before the sweep");

    _cool(sipaKey);
    _delegatedSweep(_packedFixedDepositAction(DEPOSIT), true);
    console2.log("delegated first sweep gas", _txGas());

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalBefore, DEPOSIT - FEE - TIP, "portal credit");
    assertEq(DAI_TOKEN.balanceOf(feeJar), 1 + FEE, "fee");
    assertEq(DAI_TOKEN.balanceOf(sweeper), 1 + TIP, "tip");
    assertEq(DAI_TOKEN.balanceOf(sipaKey), 0, "the address is empty");
    assertEq(sipaKey.code, abi.encodePacked(hex"ef0100", address(delegatedImplementation)), "the delegation stays");
  }

  function test_Compare_Resweep() external {
    _dealDai(sipaKey, DEPOSIT);
    _delegatedSweep(_packedFixedDepositAction(DEPOSIT), true);
    uint256 portalAfterFirst = DAI_TOKEN.balanceOf(address(portal));

    _nextBlock();
    _dealDai(sipaKey, 40 ether);
    _cool(sipaKey);
    _delegatedSweep(_packedFixedDepositAction(40 ether), false);
    console2.log("delegated resweep gas", _txGas());

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalAfterFirst, 40 ether - FEE - TIP, "second credit");
  }

  function test_AnotherKey_CannotSweep() external {
    _dealDai(sipaKey, DEPOSIT);
    _delegatedSweep(_packedFixedDepositAction(DEPOSIT - 50 ether), true);
    bytes memory action = _packedFixedDepositAction(50 ether);
    (, uint256 otherPk) = makeAddrAndKey("otherKey");
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(otherPk, _delegatedDigest(action));

    vm.prank(sweeper, sweeper);
    vm.expectRevert(DelegatedSIPA.NotTheKey.selector);
    DelegatedSIPA(payable(sipaKey)).execute(action, abi.encodePacked(r, s, v));
  }

  function test_AFailedCall_RevertsTheSweepAndKeepsTheFunds() external {
    _dealDai(sipaKey, DEPOSIT);
    _delegatedSweep(_packedFixedDepositAction(DEPOSIT - 50 ether), true);
    bytes memory action = _packedFixedDepositAction(50 ether + 1);
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(sipaKeyPk, _delegatedDigest(action));

    vm.prank(sweeper, sweeper);
    vm.expectRevert();
    DelegatedSIPA(payable(sipaKey)).execute(action, abi.encodePacked(r, s, v));

    assertEq(DAI_TOKEN.balanceOf(sipaKey), 50 ether, "funds stay");
  }

  function test_Balance_UsdtFirstSweep() external {
    deal(address(USDT), sipaKey, USDT_DEPOSIT);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));

    _cool(sipaKey);
    _delegatedSweep(_packedUsdtDepositAction(), true);
    console2.log("delegated usdt first sweep gas (without the authorization)", _txGas());

    _assertUsdtSwept(sipaKey, portalBefore);
  }

  function test_Balance_SweepsALateTransfer() external {
    _dealDai(sipaKey, DEPOSIT);
    bytes memory action = _packedBalanceDepositAction();
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(sipaKeyPk, _delegatedDigest(action));
    _dealDai(sipaKey, 7 ether);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));

    Vm7702(address(vm)).signAndAttachDelegation(address(delegatedImplementation), sipaKeyPk);
    vm.prank(sweeper, sweeper);
    DelegatedSIPA(payable(sipaKey)).execute(action, abi.encodePacked(r, s, v));
    console2.log("delegated dai first sweep with a delegatecall gas (without the authorization)", _txGas());

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalBefore, DEPOSIT + 7 ether - FEE - TIP, "portal credit");
    assertEq(DAI_TOKEN.balanceOf(sipaKey), 0, "nothing is left");
  }

  function _delegatedDigest(bytes memory _action) internal view returns (bytes32) {
    return keccak256(abi.encode(block.chainid, sipaKey, keccak256(_action)));
  }

  function _delegatedSweep(bytes memory _action, bool _delegate) internal {
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(sipaKeyPk, _delegatedDigest(_action));
    if (_delegate) {
      Vm7702(address(vm)).signAndAttachDelegation(address(delegatedImplementation), sipaKeyPk);
    }
    vm.prank(sweeper, sweeper);
    DelegatedSIPA(payable(sipaKey)).execute(_action, abi.encodePacked(r, s, v));
  }
}
