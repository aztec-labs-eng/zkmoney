// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Aztec Labs.
pragma solidity >=0.8.27;

import {IFeeJuicePortal} from "@aztec/core/interfaces/IFeeJuicePortal.sol";
import {IRollup} from "@aztec/core/interfaces/IRollup.sol";
import {OxideConstants} from "@generated/OxideConstants.gen.sol";
import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {SafeERC20} from "@oz/token/ERC20/utils/SafeERC20.sol";
import {IRelayVault} from "@periphery/interfaces/IRelayVault.sol";
import {Errors} from "@periphery/Errors.sol";

// solhint-disable-next-line oxide/no-comments
/// @notice Splits the fee asset it holds between an FPC's fee juice and its relay balance, at a fixed ratio.
contract FeeSplitter {
  using SafeERC20 for IERC20;

  event Split(uint256 feeJuiceAmount, uint256 relayAmount);

  uint256 internal constant BPS_DENOMINATOR = 10_000;

  IRelayVault public immutable RELAY_VAULT;
  IFeeJuicePortal public immutable FEE_JUICE_PORTAL;
  IERC20 public immutable FEE_ASSET;
  bytes32 public immutable FPC;
  uint256 public immutable RELAY_BPS;

  constructor(IRelayVault _relayVault, bytes32 _fpc, uint256 _relayBps) {
    require(_fpc != bytes32(0), Errors.FeeSplitter__ZeroFpc());
    require(_relayBps <= BPS_DENOMINATOR, Errors.FeeSplitter__RelayBpsTooHigh(_relayBps));
    IRollup rollup = _relayVault.ROLLUP();
    RELAY_VAULT = _relayVault;
    FEE_JUICE_PORTAL = rollup.getFeeAssetPortal();
    FEE_ASSET = rollup.getFeeAsset();
    FPC = _fpc;
    RELAY_BPS = _relayBps;

    FEE_ASSET.forceApprove(address(RELAY_VAULT), type(uint256).max);
    FEE_ASSET.forceApprove(address(FEE_JUICE_PORTAL), type(uint256).max);
  }

  function split() external {
    uint256 balance = FEE_ASSET.balanceOf(address(this));
    uint256 relayAmount = balance * RELAY_BPS / BPS_DENOMINATOR;
    uint256 feeJuiceAmount = balance - relayAmount;

    RELAY_VAULT.deposit(FPC, relayAmount);
    FEE_JUICE_PORTAL.depositToAztecPublic(FPC, feeJuiceAmount, OxideConstants.PORTAL_CONSTANT_SECRET_HASH);

    emit Split(feeJuiceAmount, relayAmount);
  }
}
