// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {DAI, USDT} from "@periphery/MainnetAddresses.sol";
import {FlexibleSIPAFixture, Vm7702} from "@test/flexible-sipa/FlexibleSIPAFixture.sol";
import {GolfedSIPAFactory} from "@test/flexible-sipa/GolfedSIPA.sol";

abstract contract GolfedSIPAFixture is FlexibleSIPAFixture {
  GolfedSIPAFactory internal golfedFactory;
  address internal golfedAddress;

  function setUp() public virtual override {
    super.setUp();
    golfedFactory = new GolfedSIPAFactory();
    golfedAddress = golfedFactory.predict(sipaKey);
  }

  function _variantContracts() internal view virtual override returns (address[] memory contracts) {
    contracts = new address[](1);
    contracts[0] = address(golfedFactory);
  }

  function _golfedSign(bytes memory _action) internal view returns (bytes memory) {
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(sipaKeyPk, golfedFactory.digest(_action));
    return abi.encodePacked(r, s, v);
  }

  function _golfedSweep(bytes memory _action) internal {
    bytes memory signature = _golfedSign(_action);
    vm.prank(sweeper, sweeper);
    golfedFactory.sweep(_action, signature);
  }
}

/// forge-config: default.isolate = true
contract GolfedSIPAForkTest is GolfedSIPAFixture {
  function test_Compare_FirstSweep() external {
    _dealDai(golfedAddress, DEPOSIT);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));

    _cool(golfedAddress);
    _golfedSweep(_packedFixedDepositAction(DEPOSIT));
    console2.log("golfed first sweep gas", _txGas());

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalBefore, DEPOSIT - FEE - TIP, "portal credit");
    assertEq(DAI_TOKEN.balanceOf(feeJar), 1 + FEE, "fee");
    assertEq(DAI_TOKEN.balanceOf(sweeper), 1 + TIP, "tip");
    assertEq(DAI_TOKEN.balanceOf(golfedAddress), 0, "the address is empty");
    assertEq(golfedAddress.code.length, 0, "no code");
    assertEq(vm.getNonce(golfedAddress), 0, "the account is gone");
  }

  function test_Compare_Resweep() external {
    _dealDai(golfedAddress, DEPOSIT);
    _golfedSweep(_packedFixedDepositAction(DEPOSIT));
    uint256 portalAfterFirst = DAI_TOKEN.balanceOf(address(portal));

    _nextBlock();
    _dealDai(golfedAddress, 40 ether);
    _cool(golfedAddress);
    _golfedSweep(_packedFixedDepositAction(40 ether));
    console2.log("golfed resweep gas", _txGas());

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalAfterFirst, 40 ether - FEE - TIP, "second credit");
  }

  function test_AFailedCall_RevertsTheSweepAndKeepsTheFunds() external {
    _dealDai(golfedAddress, DEPOSIT);
    bytes memory action = _packedFixedDepositAction(DEPOSIT + 1);
    bytes memory signature = _golfedSign(action);

    vm.prank(sweeper, sweeper);
    vm.expectRevert();
    golfedFactory.sweep(action, signature);

    assertEq(DAI_TOKEN.balanceOf(golfedAddress), DEPOSIT, "funds stay");
    assertEq(vm.getNonce(golfedAddress), 0, "no account");
  }

  function test_Eth_GoesToTheBeneficiary() external {
    vm.deal(golfedAddress, 1 ether);
    address target = makeAddr("golfedEthTarget");
    bytes memory noCalls = abi.encodePacked(uint40(block.timestamp + 1 hours), target);

    _golfedSweep(noCalls);

    assertEq(target.balance, 1 ether, "eth moved");
    assertEq(vm.getNonce(golfedAddress), 0, "the account is gone");
  }

  function test_AnotherKey_CannotSweep() external {
    _dealDai(golfedAddress, DEPOSIT);
    bytes memory action = _packedFixedDepositAction(DEPOSIT);
    (, uint256 otherPk) = makeAddrAndKey("otherKey");
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(otherPk, golfedFactory.digest(action));

    vm.prank(sweeper, sweeper);
    vm.expectRevert();
    golfedFactory.sweep(action, abi.encodePacked(r, s, v));

    assertEq(DAI_TOKEN.balanceOf(golfedAddress), DEPOSIT, "funds stay");
  }

  function test_Balance_UsdtFirstSweep() external {
    deal(address(USDT), golfedAddress, USDT_DEPOSIT);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));

    _cool(golfedAddress);
    _golfedSweep(_packedUsdtDepositAction());
    console2.log("golfed usdt first sweep gas", _txGas());

    _assertUsdtSwept(golfedAddress, portalBefore);
  }

  function test_Balance_SweepsALateTransfer() external {
    _dealDai(golfedAddress, DEPOSIT);
    bytes memory action = _packedBalanceDepositAction();
    bytes memory signature = _golfedSign(action);
    _dealDai(golfedAddress, 7 ether);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));

    vm.prank(sweeper, sweeper);
    golfedFactory.sweep(action, signature);

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalBefore, DEPOSIT + 7 ether - FEE - TIP, "portal credit");
    assertEq(DAI_TOKEN.balanceOf(golfedAddress), 0, "nothing is left");
  }
}
