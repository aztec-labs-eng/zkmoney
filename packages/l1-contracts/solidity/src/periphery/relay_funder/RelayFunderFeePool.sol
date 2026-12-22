// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Aztec Labs.
pragma solidity >=0.8.27;

import {IRollup} from "@aztec/core/interfaces/IRollup.sol";
import {IRegistry} from "@aztec/governance/interfaces/IRegistry.sol";
import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {SafeERC20} from "@oz/token/ERC20/utils/SafeERC20.sol";
import {IFeePool} from "@periphery/interfaces/IFeePool.sol";
import {IRelayVault} from "@periphery/interfaces/IRelayVault.sol";
import {Errors} from "@periphery/Errors.sol";

// solhint-disable-next-line oxide/no-comments
/// @notice Deposits the fee asset of a FeePool into a RelayVault, as the relay balance of one L2 app.
contract RelayFunderFeePool {
  using SafeERC20 for IERC20;

  event Funded(uint256 feeAssetAmount);

  IRegistry public immutable REGISTRY;
  IRollup public immutable ROLLUP;
  IFeePool public immutable FEE_POOL;
  IERC20 public immutable FEE_ASSET;
  IRelayVault public immutable RELAY_VAULT;

  bytes32 public immutable APP;

  uint256 public immutable MIN_FUNDABLE_BALANCE;

  constructor(
    IRegistry _registry,
    uint256 _rollupVersion,
    IRelayVault _relayVault,
    bytes32 _app,
    IFeePool _feePool,
    uint256 _minFundableBalance
  ) {
    require(_app != bytes32(0), Errors.RelayFunder__ZeroApp());
    require(_minFundableBalance > 0, Errors.RelayFunder__ZeroMinimumBalance());
    REGISTRY = _registry;
    ROLLUP = IRollup(address(_registry.getRollup(_rollupVersion)));
    address vaultRollup = address(_relayVault.ROLLUP());
    require(vaultRollup == address(ROLLUP), Errors.RelayFunder__VaultOfAnotherRollup(vaultRollup, address(ROLLUP)));
    FEE_ASSET = ROLLUP.getFeeAsset();
    address poolToken = address(_feePool.TOKEN());
    require(poolToken == address(FEE_ASSET), Errors.RelayFunder__FeePoolTokenNotFeeAsset(poolToken, address(FEE_ASSET)));
    FEE_POOL = _feePool;
    RELAY_VAULT = _relayVault;
    APP = _app;
    MIN_FUNDABLE_BALANCE = _minFundableBalance;

    FEE_ASSET.forceApprove(address(_relayVault), type(uint256).max);
  }

  // solhint-disable-next-line oxide/no-comments
  /// @notice The amount that a call deposits now, or 0 when the rollup is not canonical.
  function fundableBalance() external view returns (uint256 balance) {
    if (_isCanonical()) {
      balance = FEE_POOL.available(address(this));
      if (balance < MIN_FUNDABLE_BALANCE) {
        balance = 0;
      }
    }
  }

  function depositAsRelayBalance() external returns (uint256 amount) {
    require(_isCanonical(), Errors.RelayFunder__RollupNotCanonical());
    // solhint-disable-next-line oxide/no-comments
    // Pulls all that is available for this contract
    amount = FEE_POOL.pull(type(uint256).max);
    require(amount >= MIN_FUNDABLE_BALANCE, Errors.RelayFunder__BalanceBelowMinimum(amount, MIN_FUNDABLE_BALANCE));

    RELAY_VAULT.deposit(APP, amount);

    emit Funded(amount);
  }

  // solhint-disable-next-line oxide/no-comments
  /// @notice Leaves the pool once the rollup is not canonical.
  function renounce() external {
    require(!_isCanonical(), Errors.RelayFunder__RollupStillCanonical());
    uint256 leftover = FEE_ASSET.balanceOf(address(this));
    if (leftover > 0) {
      // solhint-disable-next-line oxide/no-comments
      // Nothing should send the fee asset here. But, just to be safe, return potential tokens to the pool.
      FEE_ASSET.safeTransfer(address(FEE_POOL), leftover);
    }
    FEE_POOL.renounce();
  }

  function _isCanonical() internal view returns (bool canonical) {
    canonical = address(REGISTRY.getCanonicalRollup()) == address(ROLLUP);
  }
}
