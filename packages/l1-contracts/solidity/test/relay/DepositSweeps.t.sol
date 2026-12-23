// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {DAI, USDC, USDT, NATIVE_ETH, WETH} from "@periphery/MainnetAddresses.sol";
import {DepositSweepRelayFixture} from "@test/relay/DepositSweepRelayFixture.sol";
import {RelayGasLimits} from "@test/relay/RelayGasLimits.sol";
import {RelaySpec} from "@test/relay/RelayHarness.sol";

/// Sweeps through the deposit factory's `deployAndSweep`, on rows that take no sweep tip.
/// forge-config: default.isolate = true
contract DepositSweepRelayGasTest is DepositSweepRelayFixture {
  uint128 internal constant SUSDS_DEPOSIT_FEE = 0.384e18;
  uint128 internal constant STEAKUSDC_DEPOSIT_FEE = 0.394e18;
  uint128 internal constant WETH_DEPOSIT_FEE = 0.00027e18;

  function test_GivenDai_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _sweepTwice(
      "DAI",
      address(DAI),
      address(DAI),
      2500e18,
      RelayGasLimits.DEPOSIT_SWEEP_DAI_FIRST,
      RelayGasLimits.DEPOSIT_SWEEP_DAI_LATER
    );
  }

  function test_GivenUsdc_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _sweepTwice(
      "USDC",
      address(USDC),
      address(DAI),
      2500e6,
      RelayGasLimits.DEPOSIT_SWEEP_USDC_FIRST,
      RelayGasLimits.DEPOSIT_SWEEP_USDC_LATER
    );
  }

  function test_GivenUsdt_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _sweepTwice(
      "USDT",
      address(USDT),
      address(DAI),
      2500e6,
      RelayGasLimits.DEPOSIT_SWEEP_USDT_FIRST,
      RelayGasLimits.DEPOSIT_SWEEP_USDT_LATER
    );
  }

  function test_GivenSUsds_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _listToken(SUSDS, _fee(address(depositSIPAFactory), SUSDS_DEPOSIT_FEE));
    _sweepTwice(
      "sUSDS", SUSDS, SUSDS, 2500e18, RelayGasLimits.DEPOSIT_SWEEP_SUSDS_FIRST, RelayGasLimits.DEPOSIT_SWEEP_SUSDS_LATER
    );
  }

  function test_GivenSteakUsdc_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _listToken(STEAKUSDC, _fee(address(depositSIPAFactory), STEAKUSDC_DEPOSIT_FEE));
    _sweepTwice(
      "steakUSDC",
      STEAKUSDC,
      STEAKUSDC,
      2500e18,
      RelayGasLimits.DEPOSIT_SWEEP_STEAKUSDC_FIRST,
      RelayGasLimits.DEPOSIT_SWEEP_STEAKUSDC_LATER
    );
  }

  function test_GivenWeth_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _listToken(address(WETH), _fee(address(depositSIPAFactory), WETH_DEPOSIT_FEE));
    _sweepTwice(
      "WETH",
      address(WETH),
      address(WETH),
      2 ether,
      RelayGasLimits.DEPOSIT_SWEEP_WETH_FIRST,
      RelayGasLimits.DEPOSIT_SWEEP_WETH_LATER
    );
  }

  function test_GivenEth_ThenTheFirstAndLaterSweepsHoldTheirLimits() external {
    _listToken(address(WETH), _fee(address(depositSIPAFactory), WETH_DEPOSIT_FEE));
    _sweepTwice(
      "ETH",
      NATIVE_ETH,
      address(WETH),
      2 ether,
      RelayGasLimits.DEPOSIT_SWEEP_ETH_FIRST,
      RelayGasLimits.DEPOSIT_SWEEP_ETH_LATER
    );
  }

  function _flow() internal pure override returns (string memory) {
    return "deposit sweep";
  }

  function _cap() internal pure override returns (uint64) {
    return RelayGasLimits.DEPOSIT_SWEEP_CAP;
  }

  function _depositAddress(bytes memory _intent) internal view override returns (address) {
    return depositSIPAFactory.predictSIPA(keccak256(_intent), _recovery(), RESWEEPABLE);
  }

  function _sweep(address _token, bytes memory _intent, bool) internal view override returns (RelaySpec memory) {
    return _spec(
      address(depositSIPAFactory),
      abi.encodeCall(
        depositSIPAFactory.deployAndSweep, (_recovery(), RESWEEPABLE, _token, TABLE_BENEFICIARY, _intent, "")
      )
    );
  }
}
