// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {console2} from "forge-std/console2.sol";
import {Claim, OutboxWitness, RelayCall} from "@aztec-relay/core/RelayLib.sol";
import {RelayForkFixture} from "@test/relay/RelayForkFixture.sol";
import {RelayLibCalls} from "@test/relay/RelayHarness.sol";

/// What a relayer pays to claim executed requests from the vault, against what the wallet's tips assume.
/// forge-config: default.isolate = true
contract ClaimRelayGasTest is RelayForkFixture {
  /// Siblings of the Outbox proof of a checkpoint's only message, and of one of its 128.
  uint256 internal constant SHALLOWEST_PATH = 5;
  uint256 internal constant BUSY_CHECKPOINT_PATH = 12;
  uint256 internal constant BATCH = 10;
  uint128 internal constant LATENCY_TIP = 1e18;
  /// A first write of a storage slot costs this much more than a later one.
  uint256 internal constant FIRST_WRITE_GAS = 17_100;

  function test_GivenALoneClaimAtTheShallowestPath_ThenItCostsUnderTheAssumedGas() external {
    outboxPathDepth = SHALLOWEST_PATH;

    uint256 gas = _claimEach(1);

    _log("one claim", 1, gas, CLAIM_GAS);
    assertLe(gas, CLAIM_GAS, "a lone claim at the shallowest path is over the assumed gas");
  }

  function test_GivenALoneClaimAtABusyCheckpointsPath_ThenItCostsUnderTheAssumedGas() external {
    outboxPathDepth = BUSY_CHECKPOINT_PATH;

    uint256 gas = _claimEach(1);

    _log("one claim", 1, gas, CLAIM_GAS);
    assertLe(gas, CLAIM_GAS, "a lone claim at a busy checkpoint's path is over the assumed gas");
  }

  function test_GivenALoneClaimAtTheDeepestPath_ThenItCostsOverTheAssumedGasByLessThanTheExcess() external {
    uint256 gas = _claimEach(1);

    _log("one claim", 1, gas, CLAIM_GAS);
    assertGt(gas, CLAIM_GAS, "a lone claim at the deepest path fits the assumed gas: drop the excess");
    assertLe(gas, CLAIM_GAS + LONE_CLAIM_EXCESS_GAS, "a lone claim at the deepest path is over the excess");
  }

  function test_GivenTenClaimsOfTenTrees_ThenEachCostsUnderTheAssumedGas() external {
    uint256 gas = _claimEach(BATCH);

    _log("ten claims, each in the tree of its own epoch", BATCH, gas, CLAIM_GAS);
    assertLe(gas / BATCH, CLAIM_GAS, "a claim of ten is over the assumed gas");
  }

  /// Neighbors in one tree share a word of the Outbox's nullifier bitmap, so only the first claim writes a new slot.
  function test_GivenTenClaimsOfOneTree_ThenEachCostsUnderTheAssumedGas() external {
    uint256 gas = _claimTogether(BATCH);

    _log("ten claims, neighbors in one tree", BATCH, gas, CLAIM_GAS);
    assertLe(gas / BATCH, CLAIM_GAS, "a claim of ten is over the assumed gas");
  }

  function test_GivenALatencyTipForAProverWithoutTheFeeAsset_ThenALoneClaimCostsUnderTheAssumedGas() external {
    relayLatencyTip = LATENCY_TIP;

    uint256 gas = _claimEach(1);

    _log("one claim, latency tip to a prover without the fee asset", 1, gas, CLAIM_GAS + LATENCY_TIP_CLAIM_GAS);
    assertEq(feeAsset.balanceOf(relayProver), LATENCY_TIP, "the prover gets the latency tip");
    assertLe(gas, CLAIM_GAS + LATENCY_TIP_CLAIM_GAS, "a lone claim with a latency tip is over the assumed gas");
  }

  function test_GivenTenClaimsWithLatencyTips_ThenEachCostsUnderTheAssumedGas() external {
    relayLatencyTip = LATENCY_TIP;

    uint256 gas = _claimEach(BATCH);

    _log(
      "ten claims with latency tips, each in the tree of its own epoch", BATCH, gas, CLAIM_GAS + LATENCY_TIP_CLAIM_GAS
    );
    assertLe(gas / BATCH, CLAIM_GAS + LATENCY_TIP_CLAIM_GAS, "a claim of ten with latency tips is over the gas");
  }

  /// The vault writes the app's remainder and the relayer's fee-asset balance for the first time.
  function test_GivenTheFirstClaimOfAnAppAndOfARelayer_ThenItCostsTwoFirstWritesMore() external {
    relayApp = bytes32(uint256(keccak256("relay.newApp")) >> 8);
    deal(address(feeAsset), relaySender, 0);

    uint256 gas = _claimEach(1);

    _log("one claim, the first of its app and of its relayer", 1, gas, CLAIM_GAS);
    assertLe(
      gas, CLAIM_GAS + LONE_CLAIM_EXCESS_GAS + 2 * FIRST_WRITE_GAS, "a first claim costs over two first writes more"
    );
  }

  /// Executes `_count` requests, proves each in the tree of its own epoch and claims them in one transaction.
  function _claimEach(uint256 _count) internal returns (uint256) {
    Claim[] memory claims = new Claim[](_count);
    for (uint256 i = 0; i < _count; i++) {
      RelayCall memory call = _executed();
      claims[i] = Claim({request: call.request, outbox: _proveLeaves(_leaves(_requestLeaf(call.request)))[0]});
    }
    return _claim(claims);
  }

  /// Executes `_count` requests, proves them as neighbors in one tree and claims them in one transaction.
  function _claimTogether(uint256 _count) internal returns (uint256) {
    Claim[] memory claims = new Claim[](_count);
    bytes32[] memory leaves = new bytes32[](_count);
    for (uint256 i = 0; i < _count; i++) {
      claims[i].request = _executed().request;
      leaves[i] = _requestLeaf(claims[i].request);
    }
    OutboxWitness[] memory witnesses = _proveLeaves(leaves);
    for (uint256 i = 0; i < _count; i++) {
      claims[i].outbox = witnesses[i];
    }
    return _claim(claims);
  }

  function _executed() internal returns (RelayCall memory call) {
    call = _relayCall(_spec(address(relayLib), abi.encodeCall(RelayLibCalls.argsHash, (""))), 100_000);
    _execute(call);
  }

  /// The report line of a claim transaction: its variant, Outbox path, claims, gas a claim, and the gas assumed.
  function _log(string memory _variant, uint256 _claims, uint256 _txGas, uint256 _assumed) internal view {
    console2.log(
      string.concat(
        string.concat("CLAIM|", _variant, "|", vm.toString(outboxPathDepth), "|", vm.toString(_claims), "|"),
        string.concat(vm.toString(_txGas / _claims), "|", vm.toString(_assumed))
      )
    );
  }
}
