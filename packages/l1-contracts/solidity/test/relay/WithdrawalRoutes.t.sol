// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {OxidePortal} from "@core/OxidePortal.sol";
import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {IERC4626} from "@oz/interfaces/IERC4626.sol";
import {AcrossAdapter} from "@periphery/adapters/AcrossAdapter.sol";
import {ERC4626Adapter} from "@periphery/adapters/ERC4626Adapter.sol";
import {PortalDepositAdapter} from "@periphery/adapters/PortalDepositAdapter.sol";
import {SkyConverterAdapter} from "@periphery/adapters/SkyConverterAdapter.sol";
import {IAcrossSpokePool} from "@periphery/interfaces/IAcrossSpokePool.sol";
import {IDaiUsds} from "@periphery/interfaces/IDaiUsds.sol";
import {DAI, USDT} from "@periphery/MainnetAddresses.sol";
import {MultiStepExecutor} from "@periphery/MultiStepExecutor.sol";
import {POOL3_USDT_IDX} from "@periphery/ThreePoolLib.sol";
import {RelayGasLimits} from "@test/relay/RelayGasLimits.sol";
import {WithdrawalRelayFixture} from "@test/relay/WithdrawalRelayFixture.sol";

/// The withdrawals that end in another contract: a Savings move into another portal, and a bridge-out on Across.
/// Amounts and floors are the route fork suite's.
/// forge-config: default.isolate = true
contract WithdrawalRouteRelayGasTest is WithdrawalRelayFixture {
  IDaiUsds internal constant DAI_USDS = IDaiUsds(0x3225737a9Bbb6473CB4a45b7244ACa2BeFdB276A);
  IERC4626 internal constant SUSDS = IERC4626(0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD);
  IAcrossSpokePool internal constant ACROSS_SPOKE_POOL = IAcrossSpokePool(0x5c7BCd6E7De5423a257D81B442095A1a6ced35C5);
  uint256 internal constant BNB_CHAIN_ID = 56;
  address internal constant BNB_USDT = 0x55d398326f99059fF775485246999027B3197955;
  uint8 internal constant BNB_USDT_DECIMALS = 18;
  uint256 internal constant ACROSS_FEE = 1e6;
  uint32 internal constant ACROSS_FILL_DEADLINE_OFFSET = 6 hours;

  uint256 internal constant ENTRY_DAI = 2495e18;
  uint256 internal constant ENTRY_MIN_SHARES = 2250e18;
  uint256 internal constant EXIT_SUSDS = 2000e18;
  uint256 internal constant EXIT_MIN_USDS = 2200e18;
  uint256 internal constant BRIDGED_DAI = 2495e18;
  uint256 internal constant USDT_MIN_OUT = 2460e6;

  OxidePortal internal sUsdsPortal;
  AcrossAdapter internal acrossAdapter;
  ERC4626Adapter internal erc4626Adapter;
  PortalDepositAdapter internal depositAdapter;
  SkyConverterAdapter internal skyConverterAdapter;

  function setUp() public override {
    super.setUp();
    sUsdsPortal = _buildHoldingPortal(address(SUSDS));
    acrossAdapter = new AcrossAdapter(ACROSS_SPOKE_POOL);
    erc4626Adapter = new ERC4626Adapter();
    depositAdapter = new PortalDepositAdapter();
    skyConverterAdapter = new SkyConverterAdapter(DAI_USDS);
  }

  /// A move takes no fee: all the DAI becomes sUSDS in the Savings portal.
  function test_GivenASavingsEntry_ThenTheWithdrawalHoldsItsLimit() external {
    MultiStepExecutor.UserPayload memory payload = _tipless(
      address(skyConverterAdapter),
      _noTransfers(),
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
      _withdrawal(daiPortal, ENTRY_DAI, payload),
      RelayGasLimits.WITHDRAWAL_SAVINGS_ENTRY,
      RelayGasLimits.WITHDRAWAL_CAP
    );

    assertGe(SUSDS.balanceOf(address(sUsdsPortal)), PORTAL_HOLDINGS + ENTRY_MIN_SHARES, "the portal gets the shares");
  }

  function test_GivenASavingsExit_ThenTheWithdrawalHoldsItsLimit() external {
    MultiStepExecutor.UserPayload memory payload = _tipless(
      address(erc4626Adapter),
      _noTransfers(),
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
      _withdrawal(sUsdsPortal, EXIT_SUSDS, payload),
      RelayGasLimits.WITHDRAWAL_SAVINGS_EXIT,
      RelayGasLimits.WITHDRAWAL_CAP
    );

    assertGe(DAI.balanceOf(address(daiPortal)), PORTAL_HOLDINGS + EXIT_MIN_USDS, "the portal gets the DAI");
  }

  function test_GivenAUsdtBridgeOut_ThenTheWithdrawalHoldsItsLimit() external {
    AcrossAdapter.Deposit memory deposit = AcrossAdapter.Deposit({
      inputToken: USDT,
      amount: MAX,
      destinationChainId: BNB_CHAIN_ID,
      outputToken: BNB_USDT,
      outputDecimals: BNB_USDT_DECIMALS,
      recipient: recipient,
      fee: ACROSS_FEE,
      depositor: makeAddr("relay.refundTo"),
      fillDeadlineOffset: ACROSS_FILL_DEADLINE_OFFSET
    });
    MultiStepExecutor.UserPayload memory payload = _tipless(
      address(curveAdapter),
      _feeOnly(WITHDRAWAL_FEE),
      _steps(
        _curveStep(POOL3_USDT_IDX, USDT_MIN_OUT, address(acrossAdapter)),
        _step(address(acrossAdapter), abi.encodeCall(AcrossAdapter.acrossDeposit, (deposit)))
      )
    );
    uint256 held = USDT.balanceOf(address(ACROSS_SPOKE_POOL));

    outcome = Outcome({token: USDT, holder: address(ACROSS_SPOKE_POOL), floor: held, eth: false});
    _measureFlow(
      "withdrawal",
      "USDT bridge-out on Across",
      "-",
      _withdrawal(daiPortal, BRIDGED_DAI + WITHDRAWAL_FEE, payload),
      RelayGasLimits.WITHDRAWAL_BRIDGE_OUT_USDT,
      RelayGasLimits.WITHDRAWAL_CAP
    );

    assertGe(USDT.balanceOf(address(ACROSS_SPOKE_POOL)), held + USDT_MIN_OUT, "Across gets the USDT");
  }

  function _step(address _target, bytes memory _data) internal pure returns (MultiStepExecutor.Step memory) {
    return MultiStepExecutor.Step({target: _target, data: _data});
  }

  /// Deposits all the adapter holds into `_portal`, for the commitment a real Inbox takes.
  function _depositStep(OxidePortal _portal) internal view returns (MultiStepExecutor.Step memory) {
    return _step(
      address(depositAdapter),
      abi.encodeCall(PortalDepositAdapter.portalDeposit, (IOxidePortal(address(_portal)), MAX, RECIPIENT_COMMITMENT))
    );
  }
}
