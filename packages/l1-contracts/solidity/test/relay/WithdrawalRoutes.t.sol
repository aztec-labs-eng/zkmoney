// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {OxidePortal} from "@core/OxidePortal.sol";
import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {IERC4626} from "@oz/interfaces/IERC4626.sol";
import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {AcrossAdapter} from "@periphery/adapters/AcrossAdapter.sol";
import {ERC4626Adapter} from "@periphery/adapters/ERC4626Adapter.sol";
import {PortalDepositAdapter} from "@periphery/adapters/PortalDepositAdapter.sol";
import {SkyConverterAdapter} from "@periphery/adapters/SkyConverterAdapter.sol";
import {UniswapV3Adapter} from "@periphery/adapters/UniswapV3Adapter.sol";
import {IAcrossSpokePool} from "@periphery/interfaces/IAcrossSpokePool.sol";
import {IDaiUsds} from "@periphery/interfaces/IDaiUsds.sol";
import {DAI, USDC, USDT} from "@periphery/MainnetAddresses.sol";
import {MultiStepExecutor} from "@periphery/MultiStepExecutor.sol";
import {POOL3_USDT_IDX} from "@periphery/ThreePoolLib.sol";
import {RelayGasLimits} from "@test/relay/RelayGasLimits.sol";
import {WithdrawalRelayFixture} from "@test/relay/WithdrawalRelayFixture.sol";

/// The withdrawals that end in another contract: a Savings move into another portal, and a bridge-out on Across.
/// The sUSDS moves' amounts and floors are the route fork suite's. A move pays its fee to the fee jar first, in the
/// token it burns.
/// forge-config: default.isolate = true
contract WithdrawalRouteRelayGasTest is WithdrawalRelayFixture {
  IDaiUsds internal constant DAI_USDS = IDaiUsds(0x3225737a9Bbb6473CB4a45b7244ACa2BeFdB276A);
  IERC4626 internal constant SUSDS = IERC4626(0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD);
  /// Steakhouse USDC, a MetaMorpho vault: its deposits and redeems walk the vault's market queues.
  IERC4626 internal constant STEAKUSDC = IERC4626(0xbeef088055857739C12CD3765F20b7679Def0f51);
  /// The Uniswap V3 pool a move out of a USDC vault swaps back to DAI through.
  uint24 internal constant POOL_FEE_100 = 100;
  IAcrossSpokePool internal constant ACROSS_SPOKE_POOL = IAcrossSpokePool(0x5c7BCd6E7De5423a257D81B442095A1a6ced35C5);
  uint256 internal constant BASE_CHAIN_ID = 8453;
  address internal constant BASE_USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
  uint8 internal constant BASE_USDC_DECIMALS = 6;
  uint256 internal constant BNB_CHAIN_ID = 56;
  address internal constant BNB_USDT = 0x55d398326f99059fF775485246999027B3197955;
  uint8 internal constant BNB_USDT_DECIMALS = 18;
  uint256 internal constant ACROSS_FEE = 1e6;
  uint32 internal constant ACROSS_FILL_DEADLINE_OFFSET = 6 hours;

  /// A move's fee, in the base's token and in a USDC vault's asset.
  uint256 internal constant MOVE_FEE = 0.13e18;
  uint256 internal constant MOVE_FEE_USDC = 0.13e6;
  uint256 internal constant ENTRY_DAI = 2495e18;
  uint256 internal constant ENTRY_MIN_SHARES = 2250e18;
  uint256 internal constant EXIT_SUSDS = 2000e18;
  uint256 internal constant EXIT_MIN_USDS = 2200e18;
  uint256 internal constant EXIT_STEAKUSDC = 2000e18;
  uint256 internal constant BRIDGED_DAI = 2495e18;
  uint256 internal constant USDC_MIN_OUT = 2470e6;
  uint256 internal constant USDT_MIN_OUT = 2460e6;

  OxidePortal internal sUsdsPortal;
  OxidePortal internal steakUsdcPortal;
  AcrossAdapter internal acrossAdapter;
  ERC4626Adapter internal erc4626Adapter;
  PortalDepositAdapter internal depositAdapter;
  SkyConverterAdapter internal skyConverterAdapter;

  function setUp() public override {
    super.setUp();
    sUsdsPortal = _buildHoldingPortal(address(SUSDS));
    steakUsdcPortal = _buildHoldingPortal(address(STEAKUSDC));
    acrossAdapter = new AcrossAdapter(ACROSS_SPOKE_POOL);
    erc4626Adapter = new ERC4626Adapter();
    depositAdapter = new PortalDepositAdapter();
    skyConverterAdapter = new SkyConverterAdapter(DAI_USDS);
  }

  function test_GivenASavingsEntry_ThenTheWithdrawalHoldsItsLimit() external {
    MultiStepExecutor.UserPayload memory payload = _tipless(
      address(skyConverterAdapter),
      _feeOnly(MOVE_FEE),
      _steps(
        _step(
          address(skyConverterAdapter), abi.encodeCall(SkyConverterAdapter.daiToUsds, (MAX, address(erc4626Adapter)))
        ),
        _step(
          address(erc4626Adapter),
          abi.encodeCall(ERC4626Adapter.erc4626Deposit, (SUSDS, MAX, ENTRY_MIN_SHARES, address(depositAdapter)))
        ),
        _depositStep(sUsdsPortal)
      )
    );

    outcome = Outcome({token: SUSDS, holder: address(sUsdsPortal), floor: PORTAL_HOLDINGS, eth: false});
    _measureFlow(
      "withdrawal",
      "Savings entry",
      "-",
      _withdrawal(daiPortal, ENTRY_DAI + MOVE_FEE, payload),
      RelayGasLimits.WITHDRAWAL_SAVINGS_ENTRY,
      RelayGasLimits.WITHDRAWAL_CAP
    );

    assertGe(SUSDS.balanceOf(address(sUsdsPortal)), PORTAL_HOLDINGS + ENTRY_MIN_SHARES, "the portal gets the shares");
  }

  function test_GivenASavingsExit_ThenTheWithdrawalHoldsItsLimit() external {
    uint256 fee = SUSDS.previewWithdraw(MOVE_FEE);
    MultiStepExecutor.UserPayload memory payload = _tipless(
      address(erc4626Adapter),
      _feeOnly(fee),
      _steps(
        _step(
          address(erc4626Adapter),
          abi.encodeCall(ERC4626Adapter.erc4626Redeem, (SUSDS, MAX, EXIT_MIN_USDS, address(skyConverterAdapter)))
        ),
        _step(
          address(skyConverterAdapter), abi.encodeCall(SkyConverterAdapter.usdsToDai, (MAX, address(depositAdapter)))
        ),
        _depositStep(daiPortal)
      )
    );

    outcome = Outcome({token: DAI, holder: address(daiPortal), floor: PORTAL_HOLDINGS, eth: false});
    _measureFlow(
      "withdrawal",
      "Savings exit",
      "-",
      _withdrawal(sUsdsPortal, EXIT_SUSDS + fee, payload),
      RelayGasLimits.WITHDRAWAL_SAVINGS_EXIT,
      RelayGasLimits.WITHDRAWAL_CAP
    );

    assertGe(DAI.balanceOf(address(daiPortal)), PORTAL_HOLDINGS + EXIT_MIN_USDS, "the portal gets the DAI");
  }

  function test_GivenASteakUsdcEntry_ThenTheWithdrawalHoldsItsLimit() external {
    uint256 usdc = ENTRY_DAI / 1e12;
    uint256 minShares = _floor(STEAKUSDC.previewDeposit(usdc));
    MultiStepExecutor.UserPayload memory payload = _tipless(
      address(psmAdapter),
      _feeOnly(MOVE_FEE),
      _steps(
        _psmStep(_floor(usdc), address(erc4626Adapter)),
        _vaultDepositStep(STEAKUSDC, minShares),
        _depositStep(steakUsdcPortal)
      )
    );

    outcome = Outcome({token: STEAKUSDC, holder: address(steakUsdcPortal), floor: PORTAL_HOLDINGS, eth: false});
    _measureFlow(
      "withdrawal",
      "steakUSDC entry",
      "-",
      _withdrawal(daiPortal, ENTRY_DAI + MOVE_FEE, payload),
      RelayGasLimits.WITHDRAWAL_STEAKUSDC_ENTRY,
      RelayGasLimits.WITHDRAWAL_CAP
    );

    assertGe(STEAKUSDC.balanceOf(address(steakUsdcPortal)), PORTAL_HOLDINGS + minShares, "the portal gets the shares");
  }

  function test_GivenASteakUsdcExit_ThenTheWithdrawalHoldsItsLimit() external {
    uint256 fee = STEAKUSDC.previewWithdraw(MOVE_FEE_USDC);
    uint256 minUsdc = _floor(STEAKUSDC.previewRedeem(EXIT_STEAKUSDC));
    uint256 minDai = _floor(minUsdc * 1e12);
    MultiStepExecutor.UserPayload memory payload = _tipless(
      address(erc4626Adapter),
      _feeOnly(fee),
      _steps(
        _vaultRedeemStep(STEAKUSDC, minUsdc, address(uniswapV3Adapter)),
        _usdcToDaiStep(minDai, address(depositAdapter)),
        _depositStep(daiPortal)
      )
    );

    outcome = Outcome({token: DAI, holder: address(daiPortal), floor: PORTAL_HOLDINGS, eth: false});
    _measureFlow(
      "withdrawal",
      "steakUSDC exit",
      "-",
      _withdrawal(steakUsdcPortal, EXIT_STEAKUSDC + fee, payload),
      RelayGasLimits.WITHDRAWAL_STEAKUSDC_EXIT,
      RelayGasLimits.WITHDRAWAL_CAP
    );

    assertGe(DAI.balanceOf(address(daiPortal)), PORTAL_HOLDINGS + minDai, "the portal gets the DAI");
  }

  /// A swap of Savings: sUSDS redeemed to DAI, sold to the PSM for USDC, and deposited into the steakUSDC vault.
  function test_GivenASwapOfSavingsIntoSteakUsdc_ThenTheWithdrawalHoldsItsLimit() external {
    uint256 fee = SUSDS.previewWithdraw(MOVE_FEE);
    uint256 minUsdc = _floor(EXIT_MIN_USDS / 1e12);
    uint256 minShares = _floor(STEAKUSDC.previewDeposit(minUsdc));
    MultiStepExecutor.Step[] memory steps = new MultiStepExecutor.Step[](5);
    steps[0] = _vaultRedeemStep(SUSDS, EXIT_MIN_USDS, address(skyConverterAdapter));
    steps[1] =
      _step(address(skyConverterAdapter), abi.encodeCall(SkyConverterAdapter.usdsToDai, (MAX, address(psmAdapter))));
    steps[2] = _psmStep(minUsdc, address(erc4626Adapter));
    steps[3] = _vaultDepositStep(STEAKUSDC, minShares);
    steps[4] = _depositStep(steakUsdcPortal);

    outcome = Outcome({token: STEAKUSDC, holder: address(steakUsdcPortal), floor: PORTAL_HOLDINGS, eth: false});
    _measureFlow(
      "withdrawal",
      "Savings swap",
      "sUSDS to steakUSDC",
      _withdrawal(sUsdsPortal, EXIT_SUSDS + fee, _tipless(address(erc4626Adapter), _feeOnly(fee), steps)),
      RelayGasLimits.WITHDRAWAL_SWAP_SUSDS_TO_STEAKUSDC,
      RelayGasLimits.WITHDRAWAL_CAP
    );

    assertGe(STEAKUSDC.balanceOf(address(steakUsdcPortal)), PORTAL_HOLDINGS + minShares, "the portal gets the shares");
  }

  /// The swap back: steakUSDC redeemed to USDC, swapped to DAI, and deposited into the sUSDS vault.
  function test_GivenASwapOfSteakUsdcIntoSavings_ThenTheWithdrawalHoldsItsLimit() external {
    uint256 fee = STEAKUSDC.previewWithdraw(MOVE_FEE_USDC);
    uint256 minUsdc = _floor(STEAKUSDC.previewRedeem(EXIT_STEAKUSDC));
    uint256 minDai = _floor(minUsdc * 1e12);
    uint256 minShares = _floor(SUSDS.previewDeposit(minDai));
    MultiStepExecutor.Step[] memory steps = new MultiStepExecutor.Step[](5);
    steps[0] = _vaultRedeemStep(STEAKUSDC, minUsdc, address(uniswapV3Adapter));
    steps[1] = _usdcToDaiStep(minDai, address(skyConverterAdapter));
    steps[2] = _step(
      address(skyConverterAdapter), abi.encodeCall(SkyConverterAdapter.daiToUsds, (MAX, address(erc4626Adapter)))
    );
    steps[3] = _vaultDepositStep(SUSDS, minShares);
    steps[4] = _depositStep(sUsdsPortal);

    outcome = Outcome({token: SUSDS, holder: address(sUsdsPortal), floor: PORTAL_HOLDINGS, eth: false});
    _measureFlow(
      "withdrawal",
      "Savings swap",
      "steakUSDC to sUSDS",
      _withdrawal(steakUsdcPortal, EXIT_STEAKUSDC + fee, _tipless(address(erc4626Adapter), _feeOnly(fee), steps)),
      RelayGasLimits.WITHDRAWAL_SWAP_STEAKUSDC_TO_SUSDS,
      RelayGasLimits.WITHDRAWAL_CAP
    );

    assertGe(SUSDS.balanceOf(address(sUsdsPortal)), PORTAL_HOLDINGS + minShares, "the portal gets the shares");
  }

  function test_GivenAUsdcBridgeOut_ThenTheWithdrawalHoldsItsLimit() external {
    _measureBridgeOut(
      "USDC bridge-out on Across",
      _psmStep(USDC_MIN_OUT, address(acrossAdapter)),
      _acrossDeposit(USDC, BASE_CHAIN_ID, BASE_USDC, BASE_USDC_DECIMALS),
      USDC_MIN_OUT,
      RelayGasLimits.WITHDRAWAL_BRIDGE_OUT_USDC
    );
  }

  function test_GivenAUsdtBridgeOut_ThenTheWithdrawalHoldsItsLimit() external {
    _measureBridgeOut(
      "USDT bridge-out on Across",
      _curveStep(POOL3_USDT_IDX, USDT_MIN_OUT, address(acrossAdapter)),
      _acrossDeposit(USDT, BNB_CHAIN_ID, BNB_USDT, BNB_USDT_DECIMALS),
      USDT_MIN_OUT,
      RelayGasLimits.WITHDRAWAL_BRIDGE_OUT_USDT
    );
  }

  /// A withdrawal of DAI that `_conversion` turns into the token of `_deposit`, which Across then holds.
  function _measureBridgeOut(
    string memory _flow,
    MultiStepExecutor.Step memory _conversion,
    AcrossAdapter.Deposit memory _deposit,
    uint256 _minOut,
    uint64 _limit
  ) internal {
    MultiStepExecutor.UserPayload memory payload = _tipless(
      _conversion.target,
      _feeOnly(WITHDRAWAL_FEE),
      _steps(_conversion, _step(address(acrossAdapter), abi.encodeCall(AcrossAdapter.acrossDeposit, (_deposit))))
    );
    uint256 held = _deposit.inputToken.balanceOf(address(ACROSS_SPOKE_POOL));

    outcome = Outcome({token: _deposit.inputToken, holder: address(ACROSS_SPOKE_POOL), floor: held, eth: false});
    _measureFlow(
      "withdrawal",
      _flow,
      "-",
      _withdrawal(daiPortal, BRIDGED_DAI + WITHDRAWAL_FEE, payload),
      _limit,
      RelayGasLimits.WITHDRAWAL_CAP
    );

    assertGe(_deposit.inputToken.balanceOf(address(ACROSS_SPOKE_POOL)), held + _minOut, "Across gets the converted DAI");
  }

  /// The Across deposit of all the adapter holds of `_input`, which lands `_output` on `_chainId`.
  function _acrossDeposit(IERC20 _input, uint256 _chainId, address _output, uint8 _outputDecimals)
    internal
    returns (AcrossAdapter.Deposit memory)
  {
    return AcrossAdapter.Deposit({
      inputToken: _input,
      amount: MAX,
      destinationChainId: _chainId,
      outputToken: _output,
      outputDecimals: _outputDecimals,
      recipient: recipient,
      fee: ACROSS_FEE,
      depositor: makeAddr("relay.refundTo"),
      fillDeadlineOffset: ACROSS_FILL_DEADLINE_OFFSET
    });
  }

  function _step(address _target, bytes memory _data) internal pure returns (MultiStepExecutor.Step memory) {
    return MultiStepExecutor.Step({target: _target, data: _data});
  }

  /// 99% of `_quote`: the floor a step is built with.
  function _floor(uint256 _quote) internal pure returns (uint256) {
    return _quote * 99 / 100;
  }

  /// Deposits all the adapter holds into `_vault`, and pays the shares to the portal deposit adapter.
  function _vaultDepositStep(IERC4626 _vault, uint256 _minShares)
    internal
    view
    returns (MultiStepExecutor.Step memory)
  {
    return _step(
      address(erc4626Adapter),
      abi.encodeCall(ERC4626Adapter.erc4626Deposit, (_vault, MAX, _minShares, address(depositAdapter)))
    );
  }

  function _vaultRedeemStep(IERC4626 _vault, uint256 _minAssets, address _to)
    internal
    view
    returns (MultiStepExecutor.Step memory)
  {
    return _step(address(erc4626Adapter), abi.encodeCall(ERC4626Adapter.erc4626Redeem, (_vault, MAX, _minAssets, _to)));
  }

  /// USDC to DAI on Uniswap V3's 0.01% pool.
  function _usdcToDaiStep(uint256 _minOut, address _to) internal view returns (MultiStepExecutor.Step memory) {
    bytes memory path = abi.encodePacked(address(USDC), POOL_FEE_100, address(DAI));
    return
      _step(address(uniswapV3Adapter), abi.encodeCall(UniswapV3Adapter.uniswapV3ExactIn, (path, MAX, _minOut, _to)));
  }

  /// Deposits all the adapter holds into `_portal`, for the commitment a real Inbox takes.
  function _depositStep(OxidePortal _portal) internal view returns (MultiStepExecutor.Step memory) {
    return _step(
      address(depositAdapter),
      abi.encodeCall(PortalDepositAdapter.portalDeposit, (IOxidePortal(address(_portal)), MAX, RECIPIENT_COMMITMENT))
    );
  }
}
