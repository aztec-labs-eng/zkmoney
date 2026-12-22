// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {DepositSubsidyFlowCorners} from "@test/subsidy-check/subsidies/DepositSubsidyFlowCorners.sol";

contract DepositSubsidyFlowCornersTest is DepositSubsidyFlowCorners {
  function test_Flow_v6prod_daiDepositFirstSweep_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_daiDepositFirstSweep());
  }

  function _v6prod_daiDepositFirstSweep() internal pure returns (Flow memory) {
    return _flow(25e16, 1e17, 12e18, 372_000, 2400, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_daiDepositFirstSweepUsdc_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_daiDepositFirstSweepUsdc());
  }

  function _v6prod_daiDepositFirstSweepUsdc() internal pure returns (Flow memory) {
    return _flow(25e16, 1e17, 12e18, 398_000, 2600, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_daiDepositFirstSweepUsdt_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_daiDepositFirstSweepUsdt());
  }

  function _v6prod_daiDepositFirstSweepUsdt() internal pure returns (Flow memory) {
    return _flow(25e16, 1e17, 12e18, 479_000, 2600, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_daiDepositResweep_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_daiDepositResweep());
  }

  function _v6prod_daiDepositResweep() internal pure returns (Flow memory) {
    return _flow(25e16, 1e17, 12e18, 287_000, 1800, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_daiDepositResweepUsdc_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_daiDepositResweepUsdc());
  }

  function _v6prod_daiDepositResweepUsdc() internal pure returns (Flow memory) {
    return _flow(25e16, 1e17, 12e18, 334_000, 1800, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_daiDepositResweepUsdt_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_daiDepositResweepUsdt());
  }

  function _v6prod_daiDepositResweepUsdt() internal pure returns (Flow memory) {
    return _flow(25e16, 1e17, 12e18, 399_000, 1800, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_daiRegistrationFirstSweep_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_daiRegistrationFirstSweep());
  }

  function _v6prod_daiRegistrationFirstSweep() internal pure returns (Flow memory) {
    return _flow(5e17, 1e17, 12e18, 934_000, 2400, 3.1 gwei, 3900e8);
  }

  function test_Gap_OX2566_v6prod_daiRegistrationFirstSweepTwoPasskeys_IsShortAtItsTarget() external {
    _assertShortAtTheTarget(_v6prod_daiRegistrationFirstSweepTwoPasskeys());
  }

  function _v6prod_daiRegistrationFirstSweepTwoPasskeys() internal pure returns (Flow memory) {
    return _flow(5e17, 1e17, 12e18, 1_058_000, 126_000, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_daiRegistrationFirstSweepUsdc_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_daiRegistrationFirstSweepUsdc());
  }

  function _v6prod_daiRegistrationFirstSweepUsdc() internal pure returns (Flow memory) {
    return _flow(5e17, 1e17, 12e18, 985_000, 2600, 3.1 gwei, 3900e8);
  }

  function test_Gap_OX2566_v6prod_daiRegistrationFirstSweepUsdcTwoPasskeys_IsShortAtItsTarget() external {
    _assertShortAtTheTarget(_v6prod_daiRegistrationFirstSweepUsdcTwoPasskeys());
  }

  function _v6prod_daiRegistrationFirstSweepUsdcTwoPasskeys() internal pure returns (Flow memory) {
    return _flow(5e17, 1e17, 12e18, 1_110_000, 109_500, 3.1 gwei, 3900e8);
  }

  function test_Gap_ZKM2808_v6prod_daiRegistrationFirstSweepUsdt_IsShortAtItsTarget() external {
    _assertShortAtTheTarget(_v6prod_daiRegistrationFirstSweepUsdt());
  }

  function _v6prod_daiRegistrationFirstSweepUsdt() internal pure returns (Flow memory) {
    return _flow(5e17, 1e17, 12e18, 1_041_000, 2600, 3.1 gwei, 3900e8);
  }

  function test_Gap_OX2566_v6prod_daiRegistrationFirstSweepUsdtTwoPasskeys_IsShortAtItsTarget() external {
    _assertShortAtTheTarget(_v6prod_daiRegistrationFirstSweepUsdtTwoPasskeys());
  }

  function _v6prod_daiRegistrationFirstSweepUsdtTwoPasskeys() internal pure returns (Flow memory) {
    return _flow(5e17, 1e17, 12e18, 1_166_000, 97_500, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_daiRegistrationSweep_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_daiRegistrationSweep());
  }

  function _v6prod_daiRegistrationSweep() internal pure returns (Flow memory) {
    return _flow(5e17, 1e17, 12e18, 868_000, 1800, 3.1 gwei, 3900e8);
  }

  function test_Gap_OX2566_v6prod_daiRegistrationSweepTwoPasskeys_IsShortAtItsTarget() external {
    _assertShortAtTheTarget(_v6prod_daiRegistrationSweepTwoPasskeys());
  }

  function _v6prod_daiRegistrationSweepTwoPasskeys() internal pure returns (Flow memory) {
    return _flow(5e17, 1e17, 12e18, 993_000, 120_500, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_daiRegistrationSweepUsdc_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_daiRegistrationSweepUsdc());
  }

  function _v6prod_daiRegistrationSweepUsdc() internal pure returns (Flow memory) {
    return _flow(5e17, 1e17, 12e18, 920_000, 2000, 3.1 gwei, 3900e8);
  }

  function test_Gap_OX2566_v6prod_daiRegistrationSweepUsdcTwoPasskeys_IsShortAtItsTarget() external {
    _assertShortAtTheTarget(_v6prod_daiRegistrationSweepUsdcTwoPasskeys());
  }

  function _v6prod_daiRegistrationSweepUsdcTwoPasskeys() internal pure returns (Flow memory) {
    return _flow(5e17, 1e17, 12e18, 1_044_000, 104_000, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_daiRegistrationSweepUsdt_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_daiRegistrationSweepUsdt());
  }

  function _v6prod_daiRegistrationSweepUsdt() internal pure returns (Flow memory) {
    return _flow(5e17, 1e17, 12e18, 976_000, 2000, 3.1 gwei, 3900e8);
  }

  function test_Gap_OX2566_v6prod_daiRegistrationSweepUsdtTwoPasskeys_IsShortAtItsTarget() external {
    _assertShortAtTheTarget(_v6prod_daiRegistrationSweepUsdtTwoPasskeys());
  }

  function _v6prod_daiRegistrationSweepUsdtTwoPasskeys() internal pure returns (Flow memory) {
    return _flow(5e17, 1e17, 12e18, 1_101_000, 92_000, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_susdsDepositFirstSweep_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_susdsDepositFirstSweep());
  }

  function _v6prod_susdsDepositFirstSweep() internal pure returns (Flow memory) {
    return _flow(25e16, 1e17, 12e18, 370_000, 3500, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_susdsDepositResweep_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_susdsDepositResweep());
  }

  function _v6prod_susdsDepositResweep() internal pure returns (Flow memory) {
    return _flow(25e16, 1e17, 12e18, 285_000, 2900, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_steakusdcDepositFirstSweep_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_steakusdcDepositFirstSweep());
  }

  function _v6prod_steakusdcDepositFirstSweep() internal pure returns (Flow memory) {
    return _flow(25e16, 16e16, 12e18, 375_000, 6200, 3.1 gwei, 3900e8);
  }

  function test_Flow_v6prod_steakusdcDepositResweep_IsLiveAtItsTarget() external {
    _assertLiveAtTheTarget(_v6prod_steakusdcDepositResweep());
  }

  function _v6prod_steakusdcDepositResweep() internal pure returns (Flow memory) {
    return _flow(25e16, 16e16, 12e18, 290_000, 5600, 3.1 gwei, 3900e8);
  }
}
