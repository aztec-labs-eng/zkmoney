// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {console2} from "forge-std/console2.sol";
import {DAI, USDT} from "@periphery/MainnetAddresses.sol";
import {ISIPA} from "@periphery/interfaces/ISIPA.sol";
import {FlexibleSIPAFixture, Vm7702} from "@test/flexible-sipa/FlexibleSIPAFixture.sol";

/// forge-config: default.isolate = true
contract CloneSIPAForkTest is FlexibleSIPAFixture {
  function test_FirstSweep_TwoTransactions() external {
    (address clone, bytes memory intentData) = _fundClone(DEPOSIT);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));

    _cool(clone);
    vm.prank(sweeper, sweeper);
    sipaFactories.deposit.deploySIPA(keccak256(intentData), RECOVERY_COMMITMENT, true);
    uint256 deployGas = _txGas();
    _cool(clone);
    vm.prank(sweeper, sweeper);
    ISIPA(clone).sweep(address(DAI), sweeper, intentData, "");
    uint256 sweepGas = _txGas();

    console2.log("clone deploy tx gas", deployGas);
    console2.log("clone sweep tx gas", sweepGas);
    console2.log("clone first sweep, two txs, total gas", deployGas + sweepGas);
    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalBefore, DEPOSIT - FEE - TIP, "portal credit");
    assertEq(DAI_TOKEN.balanceOf(feeJar), 1 + FEE, "fee");
    assertEq(DAI_TOKEN.balanceOf(sweeper), 1 + TIP, "tip");
  }

  function test_FirstSweep_OneTransaction() external {
    (address clone, bytes memory intentData) = _fundClone(DEPOSIT);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));

    _cool(clone);
    vm.prank(sweeper, sweeper);
    deployAndSweep.run(sipaFactories.deposit, RECOVERY_COMMITMENT, address(DAI), sweeper, intentData);
    console2.log("clone first sweep, one tx, gas", _txGas());

    assertEq(DAI_TOKEN.balanceOf(address(portal)) - portalBefore, DEPOSIT - FEE - TIP, "portal credit");
  }

  function test_Resweep() external {
    (address clone, bytes memory intentData) = _fundClone(DEPOSIT);
    vm.prank(sweeper, sweeper);
    deployAndSweep.run(sipaFactories.deposit, RECOVERY_COMMITMENT, address(DAI), sweeper, intentData);

    _nextBlock();
    _dealDai(clone, 40 ether);
    _cool(clone);
    vm.prank(sweeper, sweeper);
    ISIPA(clone).sweep(address(DAI), sweeper, intentData, "");
    console2.log("clone resweep gas", _txGas());
  }

  function test_UsdtFirstSweep() external {
    bytes memory intentData = abi.encode(RECIPIENT);
    address clone = sipaFactories.deposit.predictSIPA(keccak256(intentData), RECOVERY_COMMITMENT, true);
    deal(address(USDT), clone, USDT_DEPOSIT);
    uint256 portalBefore = DAI_TOKEN.balanceOf(address(portal));

    _cool(clone);
    vm.prank(sweeper, sweeper);
    deployAndSweep.run(sipaFactories.deposit, RECOVERY_COMMITMENT, address(USDT), sweeper, intentData);
    console2.log("clone usdt first sweep gas", _txGas());

    _assertUsdtSwept(clone, portalBefore);
  }
}
