// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IRegistry} from "@aztec/governance/interfaces/IRegistry.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FeePool} from "@periphery/fee_pool/FeePool.sol";
import {FPCFunderFeePool} from "@periphery/fpc_funder/FPCFunderFeePool.sol";
import {IFeePool} from "@periphery/interfaces/IFeePool.sol";
import {RelayFunderFeePool} from "@periphery/relay_funder/RelayFunderFeePool.sol";
import {RelayForkFixture} from "@test/relay/RelayForkFixture.sol";
import {RelayGasLimits} from "@test/relay/RelayGasLimits.sol";

/// forge-config: default.isolate = true
contract FundingRelayGasTest is RelayForkFixture {
  bytes32 internal constant FPC = bytes32(uint256(keccak256("relay.fpc")) >> 8);
  uint256 internal constant MIN_FUNDABLE_BALANCE = 500e18;
  uint192 internal constant DAILY_ALLOWANCE = 10_000e18;
  uint256 internal constant POOL_BALANCE = 100_000e18;
  uint256 internal constant PORTAL_BALANCE = 1e18;

  FeePool internal pool;
  FPCFunderFeePool internal fpcFunder;
  RelayFunderFeePool internal relayFunder;
  address internal feeJuicePortal;

  /// A fee pool that both funders draw from, and a fee juice portal that holds fee asset, as mainnet's does.
  function setUp() public override {
    super.setUp();
    pool = new FeePool(address(this), IERC20(address(feeAsset)));
    fpcFunder = new FPCFunderFeePool(IRegistry(address(registry)), ROLLUP_VERSION, FPC, pool, MIN_FUNDABLE_BALANCE);
    relayFunder = new RelayFunderFeePool(
      IRegistry(address(registry)), ROLLUP_VERSION, relayVault, RELAY_APP, pool, MIN_FUNDABLE_BALANCE
    );
    _append(address(fpcFunder));
    _append(address(relayFunder));
    feeJuicePortal = address(rollup.getFeeAssetPortal());
    deal(address(feeAsset), address(pool), POOL_BALANCE);
    deal(address(feeAsset), feeJuicePortal, PORTAL_BALANCE);
  }

  function test_ThenFundingTheFpcHoldsItsLimit() external {
    _measureFlow(
      "FPC funding",
      "fee asset",
      "-",
      _spec(address(fpcFunder), abi.encodeCall(fpcFunder.depositAsFeeJuice, ())),
      RelayGasLimits.FPC_FUNDING,
      RelayGasLimits.FPC_FUNDING_CAP
    );

    assertEq(feeAsset.balanceOf(feeJuicePortal), PORTAL_BALANCE + DAILY_ALLOWANCE, "the portal holds the allowance");
  }

  function test_ThenFundingTheRelayBalanceHoldsItsLimit() external {
    uint256 vaultBalance = feeAsset.balanceOf(address(relayVault));

    _measureFlow(
      "relay funding",
      "fee asset",
      "-",
      _spec(address(relayFunder), abi.encodeCall(relayFunder.depositAsRelayBalance, ())),
      RelayGasLimits.RELAY_FUNDING,
      RelayGasLimits.RELAY_FUNDING_CAP
    );

    assertGe(
      feeAsset.balanceOf(address(relayVault)) + uint256(RELAY_TIP) + 1e9,
      vaultBalance + DAILY_ALLOWANCE,
      "the vault holds the allowance, less the claim of this relay"
    );
  }

  function _append(address _spender) internal {
    pool.append(
      IFeePool.SpenderConfig({
        spender: _spender,
        idleTimeout: 90 days,
        reserve: 0,
        activeUntil: type(uint64).max,
        amountPerPeriod: DAILY_ALLOWANCE,
        period: 1 days
      }),
      0
    );
  }
}
