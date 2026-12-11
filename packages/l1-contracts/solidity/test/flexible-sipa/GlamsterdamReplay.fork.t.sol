// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {DAI, USDT} from "@periphery/MainnetAddresses.sol";
import {ISIPA} from "@periphery/interfaces/ISIPA.sol";
import {GolfedSIPAFixture} from "@test/flexible-sipa/GolfedSIPA.fork.t.sol";
import {ReadableDelegatedSIPAFixture} from "@test/flexible-sipa/ReadableDelegatedSIPA.fork.t.sol";

/// forge-config: default.isolate = true
contract GlamsterdamReplayDump is GolfedSIPAFixture, ReadableDelegatedSIPAFixture {
  function setUp() public override(GolfedSIPAFixture, ReadableDelegatedSIPAFixture) {
    super.setUp();
  }

  function _variantContracts()
    internal
    view
    override(GolfedSIPAFixture, ReadableDelegatedSIPAFixture)
    returns (address[] memory contracts)
  {
    contracts = new address[](2);
    contracts[0] = address(golfedFactory);
    contracts[1] = address(readableImplementation);
  }

  function test_Dump_StateForAReplay() external {
    if (!vm.envOr("DUMP_SIPA_STATE", false)) return;
    address funder = makeAddr("replayFunder");
    (address clone, bytes memory intentData) = _fundClone(DEPOSIT);
    _dealDai(golfedAddress, DEPOSIT);
    _dealDai(sipaKey, DEPOSIT);
    _dealDai(funder, 1000 ether);
    uint256 snapshot = vm.snapshotState();
    vm.record();

    vm.prank(sweeper, sweeper);
    deployAndSweep.run(sipaFactories.deposit, RECOVERY_COMMITMENT, address(DAI), sweeper, intentData);
    _golfedSweep(_packedFixedDepositAction(DEPOSIT));
    _readableSweep(_readableFixedDepositAction(DEPOSIT), true);
    vm.startPrank(funder);
    DAI_TOKEN.transfer(clone, 40 ether);
    DAI_TOKEN.transfer(golfedAddress, 40 ether);
    DAI_TOKEN.transfer(sipaKey, 40 ether);
    vm.stopPrank();
    _nextBlock();
    vm.prank(sweeper, sweeper);
    ISIPA(clone).sweep(address(DAI), sweeper, intentData, "");
    _golfedSweep(_packedFixedDepositAction(40 ether));
    (address[] memory targets, bytes[] memory data, bool[] memory delegates) = _daiDepositCalls();
    _readableSweep(_readableAction(targets, data, delegates), false);

    address[10] memory accounts = [
      address(DAI),
      address(portal),
      address(portal.INBOX()),
      address(forwardingTable),
      address(sipaFactories.deposit),
      sipaFactories.deposit.IMPLEMENTATION(),
      address(deployAndSweep),
      address(golfedFactory),
      address(readableImplementation),
      address(portalDepositAdapter)
    ];
    bytes32[][] memory slots = new bytes32[][](accounts.length);
    for (uint256 i = 0; i < accounts.length; i++) {
      (bytes32[] memory reads,) = vm.accesses(accounts[i]);
      slots[i] = reads;
    }
    vm.revertToState(snapshot);
    for (uint256 i = 0; i < accounts.length; i++) {
      console2.log(string.concat("CODE ", vm.toString(accounts[i]), " ", vm.toString(accounts[i].code)));
      for (uint256 j = 0; j < slots[i].length; j++) {
        console2.log(
          string.concat(
            "SLOT ",
            vm.toString(accounts[i]),
            " ",
            vm.toString(slots[i][j]),
            " ",
            vm.toString(vm.load(accounts[i], slots[i][j]))
          )
        );
      }
    }
    console2.log(string.concat("ADDR clone ", vm.toString(clone)));
    console2.log(string.concat("ADDR golfed ", vm.toString(golfedAddress)));
    console2.log(string.concat("ADDR sipaKey ", vm.toString(sipaKey)));
    console2.log(string.concat("ADDR sweeper ", vm.toString(sweeper)));
    console2.log(string.concat("ADDR funder ", vm.toString(funder)));
    console2.log(string.concat("ADDR feeJar ", vm.toString(feeJar)));
    console2.log(string.concat("ADDR dai ", vm.toString(address(DAI))));
    console2.log(string.concat("ADDR portal ", vm.toString(address(portal))));
    console2.log(string.concat("ADDR depositFactory ", vm.toString(address(sipaFactories.deposit))));
    console2.log(string.concat("ADDR deployAndSweep ", vm.toString(address(deployAndSweep))));
    console2.log(string.concat("ADDR golfedFactory ", vm.toString(address(golfedFactory))));
    console2.log(string.concat("ADDR readableImplementation ", vm.toString(address(readableImplementation))));
    console2.log(string.concat("ADDR portalDepositAdapter ", vm.toString(address(portalDepositAdapter))));
    console2.log(string.concat("DATA intentData ", vm.toString(intentData)));
  }
}
