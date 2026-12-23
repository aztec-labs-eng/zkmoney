// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {console2} from "forge-std/console2.sol";
import {IMulticall3} from "forge-std/interfaces/IMulticall3.sol";
import {DepositSIPAFactory} from "@periphery/DepositSIPAFactory.sol";
import {IForwardingTable} from "@periphery/interfaces/IForwardingTable.sol";
import {DAI, USDC, USDT, NATIVE_ETH, WETH} from "@periphery/MainnetAddresses.sol";
import {SIPABase} from "@periphery/SIPABase.sol";
import {DepositSweepRelayFixture} from "@test/relay/DepositSweepRelayFixture.sol";
import {RelayGasLimits} from "@test/relay/RelayGasLimits.sol";
import {RelaySpec} from "@test/relay/RelayHarness.sol";

/// Sweeps of the addresses of a factory without `deployAndSweep`, as Multicall3 batches: a `deploySIPA` that may fail
/// and the `sweep` for an address without code, and the `sweep` alone for one with code. The factory's rows are
/// today's: the tip goes to the fee jar, which the sweep names as its relayer.
/// forge-config: default.isolate = true
contract OldFactorySweepRelayGasTest is DepositSweepRelayFixture {
  address internal constant MULTICALL3 = 0xcA11bde05977b3631167028862bE2a173976CA11;
  /// Aztec's tooling holds Multicall3's signed deployment transaction: 19 bytes of RLP head, then its creation code.
  string internal constant MULTICALL3_DEPLOYMENT = "../node_modules/@aztec-labs/ethereum/dest/contracts/multicall.js";
  uint256 internal constant DEPLOYMENT_HEAD_BYTES = 19;
  uint256 internal constant CREATION_CODE_BYTES = 3840;

  uint128 internal constant STABLE_SWEEP_TIP = 0.25e18;
  uint128 internal constant DAI_BENEFICIARY_FEE = 0.15e18;
  uint128 internal constant SUSDS_BENEFICIARY_FEE = 0.134e18;
  uint128 internal constant STEAKUSDC_BENEFICIARY_FEE = 0.144e18;
  uint128 internal constant WETH_SWEEP_TIP = 0.00017e18;
  uint128 internal constant WETH_BENEFICIARY_FEE = 0.0001e18;

  DepositSIPAFactory internal oldFactory;
  address internal feeJar = makeAddr("relay.feeJar");

  function setUp() public override {
    super.setUp();
    _deployMulticall3();
    oldFactory = new DepositSIPAFactory(forwardingTable);
    IForwardingTable.FactoryFees[] memory fees = new IForwardingTable.FactoryFees[](1);
    fees[0] = _oldFactoryFees(DAI_BENEFICIARY_FEE, STABLE_SWEEP_TIP);
    vm.prank(OWNER);
    forwardingTable.addFactories(address(DAI), fees);
  }

  function test_GivenDai_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _sweepTwice(
      "DAI",
      address(DAI),
      address(DAI),
      2500e18,
      RelayGasLimits.OLD_FACTORY_SWEEP_DAI_FIRST,
      RelayGasLimits.OLD_FACTORY_SWEEP_DAI_LATER
    );
  }

  function test_GivenUsdc_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _sweepTwice(
      "USDC",
      address(USDC),
      address(DAI),
      2500e6,
      RelayGasLimits.OLD_FACTORY_SWEEP_USDC_FIRST,
      RelayGasLimits.OLD_FACTORY_SWEEP_USDC_LATER
    );
  }

  function test_GivenUsdt_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _sweepTwice(
      "USDT",
      address(USDT),
      address(DAI),
      2500e6,
      RelayGasLimits.OLD_FACTORY_SWEEP_USDT_FIRST,
      RelayGasLimits.OLD_FACTORY_SWEEP_USDT_LATER
    );
  }

  function test_GivenSUsds_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _listToken(SUSDS, _oldFactoryFees(SUSDS_BENEFICIARY_FEE, STABLE_SWEEP_TIP));
    _sweepTwice(
      "sUSDS",
      SUSDS,
      SUSDS,
      2500e18,
      RelayGasLimits.OLD_FACTORY_SWEEP_SUSDS_FIRST,
      RelayGasLimits.OLD_FACTORY_SWEEP_SUSDS_LATER
    );
  }

  function test_GivenSteakUsdc_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _listToken(STEAKUSDC, _oldFactoryFees(STEAKUSDC_BENEFICIARY_FEE, STABLE_SWEEP_TIP));
    _sweepTwice(
      "steakUSDC",
      STEAKUSDC,
      STEAKUSDC,
      2500e18,
      RelayGasLimits.OLD_FACTORY_SWEEP_STEAKUSDC_FIRST,
      RelayGasLimits.OLD_FACTORY_SWEEP_STEAKUSDC_LATER
    );
  }

  function test_GivenWeth_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _listToken(address(WETH), _oldFactoryFees(WETH_BENEFICIARY_FEE, WETH_SWEEP_TIP));
    _sweepTwice(
      "WETH",
      address(WETH),
      address(WETH),
      2 ether,
      RelayGasLimits.OLD_FACTORY_SWEEP_WETH_FIRST,
      RelayGasLimits.OLD_FACTORY_SWEEP_WETH_LATER
    );
  }

  function test_GivenEth_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _listToken(address(WETH), _oldFactoryFees(WETH_BENEFICIARY_FEE, WETH_SWEEP_TIP));
    _sweepTwice(
      "ETH",
      NATIVE_ETH,
      address(WETH),
      2 ether,
      RelayGasLimits.OLD_FACTORY_SWEEP_ETH_FIRST,
      RelayGasLimits.OLD_FACTORY_SWEEP_ETH_LATER
    );
  }

  /// A create that finds its address taken burns all the gas it was given: 63/64 of what the factory has, which is
  /// 63/64 of what the batch has. The sweep after it runs on the 32nd that is left.
  function test_GivenAnAddressWithCode_ThenABatchWithTheDeployCallNeedsOverTwentyFiveTimesTheGas() external {
    bytes memory intent = abi.encode(RECIPIENT_COMMITMENT);
    sweptToken = address(DAI);
    sweptAddress = oldFactory.deploySIPA(keccak256(intent), _recovery(), RESWEEPABLE);
    _fund(sweptToken, sweptAddress, 2500e18);
    _nextBlock();

    uint256 sweepAlone = _minGasLimit(_relayCall(_sweep(sweptToken, intent, true), SEARCH_CEILING));
    uint256 withDeploy = _minGasLimit(_relayCall(_sweep(sweptToken, intent, false), SEARCH_CEILING));

    console2.log(
      string.concat(
        "NOTE|the smallest gas limit of an old-factory DAI sweep of an address with code, batched with `deploySIPA`|",
        vm.toString(withDeploy)
      )
    );
    assertGt(withDeploy, 25 * sweepAlone, "the failed deploy leaves the sweep over a 25th of the gas");
  }

  function _flow() internal pure override returns (string memory) {
    return "old-factory sweep";
  }

  function _cap() internal pure override returns (uint64) {
    return RelayGasLimits.OLD_FACTORY_SWEEP_CAP;
  }

  function _depositAddress(bytes memory _intent) internal view override returns (address) {
    return oldFactory.predictSIPA(keccak256(_intent), _recovery(), RESWEEPABLE);
  }

  /// A `deploySIPA` that finds the address deployed burns nearly all the gas the batch has left, so the batch of an
  /// address with code carries the sweep alone.
  function _sweep(address _token, bytes memory _intent, bool _hasCode)
    internal
    view
    override
    returns (RelaySpec memory)
  {
    IMulticall3.Call3[] memory calls = new IMulticall3.Call3[](_hasCode ? 1 : 2);
    if (!_hasCode) {
      calls[0] = IMulticall3.Call3({
        target: address(oldFactory),
        allowFailure: true,
        callData: abi.encodeCall(oldFactory.deploySIPA, (keccak256(_intent), _recovery(), RESWEEPABLE))
      });
    }
    calls[calls.length - 1] = IMulticall3.Call3({
      target: _depositAddress(_intent),
      allowFailure: false,
      callData: abi.encodeCall(SIPABase.sweep, (_token, feeJar, _intent, ""))
    });
    return _spec(MULTICALL3, abi.encodeCall(IMulticall3.aggregate3, (calls)));
  }

  function _emptyFeeRecipients(address _feeToken) internal override {
    super._emptyFeeRecipients(_feeToken);
    deal(_feeToken, feeJar, 0);
  }

  function _oldFactoryFees(uint128 _beneficiaryFee, uint128 _sweepTip)
    internal
    view
    returns (IForwardingTable.FactoryFees memory)
  {
    return IForwardingTable.FactoryFees({
      sipaFactory: address(oldFactory), beneficiaryFee: _beneficiaryFee, sweepTip: _sweepTip
    });
  }

  /// Puts Multicall3's code at its address, from the creation code of its deployment transaction.
  function _deployMulticall3() internal {
    if (MULTICALL3.code.length > 0) {
      return;
    }
    string memory source = vm.readFile(MULTICALL3_DEPLOYMENT);
    bytes memory deployment = vm.parseBytes(vm.split(vm.split(source, "const tx = '")[1], "'")[0]);
    bytes memory creationCode = new bytes(CREATION_CODE_BYTES);
    for (uint256 i = 0; i < CREATION_CODE_BYTES; i++) {
      creationCode[i] = deployment[DEPLOYMENT_HEAD_BYTES + i];
    }
    address deployed;
    assembly ("memory-safe") {
      deployed := create(0, add(creationCode, 0x20), mload(creationCode))
    }
    require(deployed != address(0), "Multicall3 did not deploy");
    vm.etch(MULTICALL3, deployed.code);
  }
}
