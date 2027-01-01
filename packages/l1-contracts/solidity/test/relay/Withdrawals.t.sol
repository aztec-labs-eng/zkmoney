// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {OxidePortal} from "@core/OxidePortal.sol";
import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {DAI, USDC, USDT, WETH} from "@periphery/MainnetAddresses.sol";
import {MultiStepExecutor} from "@periphery/MultiStepExecutor.sol";
import {POOL3_USDC_IDX, POOL3_USDT_IDX} from "@periphery/ThreePoolLib.sol";
import {RelayGasLimits} from "@test/relay/RelayGasLimits.sol";
import {FlowGas} from "@test/relay/RelayHarness.sol";
import {WithdrawalRelayFixture} from "@test/relay/WithdrawalRelayFixture.sol";

/// The payouts the wallet builds, with the swap sizes and floors of the payout and route fork suites: the pinned
/// state holds the pool ticks those swaps cross.
/// forge-config: default.isolate = true
contract WithdrawalRelayGasTest is WithdrawalRelayFixture {
  uint256 internal constant AMOUNT = 2500e18;
  uint256 internal constant PAID = AMOUNT - WITHDRAWAL_FEE;
  uint256 internal constant GAS_DAI = 50e18;
  uint256 internal constant PAID_BESIDE_GAS = PAID - GAS_DAI;
  uint256 internal constant GAS_USDC_MIN_OUT = 49.5e6;
  uint256 internal constant GAS_ETH_MIN_OUT = 0.025e18;
  uint256 internal constant USDT_MIN_OUT = 2410e6;
  uint256 internal constant ETH_ROUTE_DAI = 2495e18;
  uint256 internal constant ETH_ROUTE_USDC_MIN_OUT = 2470e6;
  uint256 internal constant ETH_MIN_OUT = 1.3e18;
  uint256 internal constant WETH_AMOUNT = 1 ether;
  uint256 internal constant WETH_WITHDRAWAL_FEE = 0.0001 ether;
  uint128 internal constant LATENCY_TIP = 1e18;

  function test_GivenADaiPayout_ThenTheWithdrawalHoldsItsLimit() external {
    _withdraw(
      "DAI", DAI, false, _tipless(recipient, _feeOnly(WITHDRAWAL_FEE), _noSteps()), RelayGasLimits.WITHDRAWAL_DAI
    );

    assertEq(DAI.balanceOf(recipient), PAID, "the recipient gets the DAI");
    assertEq(DAI.balanceOf(feeJar), WITHDRAWAL_FEE, "the fee jar gets the fee");
  }

  function test_GivenAUsdcPayout_ThenTheWithdrawalHoldsItsLimit() external {
    MultiStepExecutor.UserPayload memory payload =
      _tipless(address(psmAdapter), _feeOnly(WITHDRAWAL_FEE), _steps(_psmStep(PAID / 1e12, recipient)));

    _withdraw("USDC", USDC, false, payload, RelayGasLimits.WITHDRAWAL_USDC);

    assertEq(USDC.balanceOf(recipient), PAID / 1e12, "the recipient gets the USDC");
  }

  function test_GivenAUsdtPayout_ThenTheWithdrawalHoldsItsLimit() external {
    MultiStepExecutor.UserPayload memory payload = _tipless(
      address(curveAdapter), _feeOnly(WITHDRAWAL_FEE), _steps(_curveStep(POOL3_USDT_IDX, USDT_MIN_OUT, recipient))
    );

    _withdraw("USDT", USDT, false, payload, RelayGasLimits.WITHDRAWAL_USDT);

    assertGe(USDT.balanceOf(recipient), USDT_MIN_OUT, "the recipient gets the USDT");
  }

  function test_GivenADaiPayoutWithAGasShare_ThenTheWithdrawalHoldsItsLimit() external {
    MultiStepExecutor.UserPayload memory payload = _tipless(
      address(psmAdapter),
      _feeAndLane(PAID_BESIDE_GAS, recipient),
      _steps(_psmStep(GAS_USDC_MIN_OUT, address(uniswapV3Adapter)), _swapStep(GAS_ETH_MIN_OUT), _unwrapStep(recipient))
    );

    _withdraw("DAI with gas", DAI, true, payload, RelayGasLimits.WITHDRAWAL_DAI_WITH_GAS);

    assertEq(DAI.balanceOf(recipient), PAID_BESIDE_GAS, "the recipient gets the DAI");
    assertGe(recipient.balance, GAS_ETH_MIN_OUT, "the recipient gets the gas share");
  }

  function test_GivenAUsdcPayoutWithAGasShare_ThenTheWithdrawalHoldsItsLimit() external {
    MultiStepExecutor.UserPayload memory payload = _tipless(
      address(curveAdapter),
      _feeAndLane(PAID_BESIDE_GAS, address(psmAdapter)),
      _steps(
        _psmStep(PAID_BESIDE_GAS / 1e12, recipient),
        _curveStep(POOL3_USDC_IDX, GAS_USDC_MIN_OUT, address(uniswapV3Adapter)),
        _swapStep(GAS_ETH_MIN_OUT),
        _unwrapStep(recipient)
      )
    );

    _withdraw("USDC with gas", USDC, true, payload, RelayGasLimits.WITHDRAWAL_USDC_WITH_GAS);

    assertEq(USDC.balanceOf(recipient), PAID_BESIDE_GAS / 1e12, "the recipient gets the USDC");
    assertGe(recipient.balance, GAS_ETH_MIN_OUT, "the recipient gets the gas share");
  }

  function test_GivenAUsdtPayoutWithAGasShare_ThenTheWithdrawalHoldsItsLimit() external {
    MultiStepExecutor.UserPayload memory payload = _tipless(
      address(psmAdapter),
      _feeAndLane(PAID_BESIDE_GAS, address(curveAdapter)),
      _steps(
        _curveStep(POOL3_USDT_IDX, USDT_MIN_OUT, recipient),
        _psmStep(GAS_USDC_MIN_OUT, address(uniswapV3Adapter)),
        _swapStep(GAS_ETH_MIN_OUT),
        _unwrapStep(recipient)
      )
    );

    _withdraw("USDT with gas", USDT, true, payload, RelayGasLimits.WITHDRAWAL_USDT_WITH_GAS);

    assertGe(USDT.balanceOf(recipient), USDT_MIN_OUT, "the recipient gets the USDT");
    assertGe(recipient.balance, GAS_ETH_MIN_OUT, "the recipient gets the gas share");
  }

  function test_GivenAnEthPayoutOfDai_ThenTheWithdrawalHoldsItsLimit() external {
    MultiStepExecutor.UserPayload memory payload = _tipless(
      address(psmAdapter),
      _feeOnly(WITHDRAWAL_FEE),
      _steps(
        _psmStep(ETH_ROUTE_USDC_MIN_OUT, address(uniswapV3Adapter)), _swapStep(ETH_MIN_OUT), _unwrapStep(recipient)
      )
    );

    outcome = Outcome({token: IERC20(address(0)), holder: address(0), floor: 0, eth: true});
    _measureFlow(
      "withdrawal",
      "ETH from DAI",
      "-",
      _withdrawal(daiPortal, ETH_ROUTE_DAI + WITHDRAWAL_FEE, payload),
      RelayGasLimits.WITHDRAWAL_ETH_FROM_DAI,
      RelayGasLimits.WITHDRAWAL_CAP
    );

    assertGe(recipient.balance, ETH_MIN_OUT, "the recipient gets the ETH");
  }

  function test_GivenAnEthPayoutOfWeth_ThenTheWithdrawalHoldsItsLimit() external {
    OxidePortal wethPortal = _buildHoldingPortal(address(WETH));
    MultiStepExecutor.UserPayload memory payload =
      _tipless(address(wethAdapter), _feeOnly(WETH_WITHDRAWAL_FEE), _steps(_unwrapStep(recipient)));

    outcome = Outcome({token: IERC20(address(0)), holder: address(0), floor: 0, eth: true});
    _measureFlow(
      "withdrawal",
      "ETH from WETH",
      "-",
      _withdrawal(wethPortal, WETH_AMOUNT, payload),
      RelayGasLimits.WITHDRAWAL_ETH_FROM_WETH,
      RelayGasLimits.WITHDRAWAL_CAP
    );

    assertEq(recipient.balance, WETH_AMOUNT - WETH_WITHDRAWAL_FEE, "the recipient gets the ETH");
    assertEq(WETH.balanceOf(feeJar), WETH_WITHDRAWAL_FEE, "the fee jar gets the fee");
  }

  /// The request is the DAI payout's, so it holds the same limit. Its claim also pays the prover.
  function test_GivenALatencyTip_ThenTheClaimPaysTheProver() external {
    relayLatencyTip = LATENCY_TIP;

    FlowGas memory gas = _withdraw(
      "DAI, latency tip",
      DAI,
      false,
      _tipless(recipient, _feeOnly(WITHDRAWAL_FEE), _noSteps()),
      RelayGasLimits.WITHDRAWAL_DAI
    );

    assertEq(feeAsset.balanceOf(relayProver), LATENCY_TIP, "the prover gets the latency tip");
    assertLe(gas.claimGas, CLAIM_GAS + LATENCY_TIP_CLAIM_GAS, "the claim is over what the tips assume");
  }

  /// Relays a DAI withdrawal that must leave `_token`, and ETH for a gas share, at the recipient.
  function _withdraw(
    string memory _variant,
    IERC20 _token,
    bool _eth,
    MultiStepExecutor.UserPayload memory _userPayload,
    uint64 _limit
  ) internal returns (FlowGas memory) {
    outcome = Outcome({token: _token, holder: recipient, floor: 0, eth: _eth});
    return _measureFlow(
      "withdrawal", _variant, "-", _withdrawal(daiPortal, AMOUNT, _userPayload), _limit, RelayGasLimits.WITHDRAWAL_CAP
    );
  }
}
