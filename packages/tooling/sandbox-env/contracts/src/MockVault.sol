// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice A sandbox stand-in for a MetaMorpho vault. `liquidity` is what its markets can pay out
/// now; past it a withdrawal reverts as MetaMorpho's does. Paused, it takes and pays out nothing.
/// `depositCap` is the most assets it holds; a deposit past it reverts, as MetaMorpho's does at its
/// supply caps. Assets sent to it straight raise the share price. Its fees, in basis points, come
/// out of what enters and leaves and go to its owner; the previews quote them.
contract MockVault is ERC4626, Ownable, Pausable {
    using Math for uint256;

    uint256 private constant UNLIMITED = type(uint256).max;
    uint256 private constant BPS = 10_000;

    /// @notice Assets that can leave now. Deposits add to it and withdrawals spend it.
    uint256 public liquidity = UNLIMITED;
    /// @notice The most assets the vault holds.
    uint256 public depositCap = UNLIMITED;
    uint256 public depositFeeBps;
    uint256 public redeemFeeBps;

    event LiquiditySet(uint256 assets);
    event FeesSet(uint256 depositBps, uint256 redeemBps);
    event DepositCapSet(uint256 assets);

    error NotEnoughLiquidity();
    error FeeTooHigh();
    error AllCapsReached();

    constructor(IERC20 asset_, string memory name_, string memory symbol_, address owner_)
        ERC20(name_, symbol_)
        ERC4626(asset_)
        Ownable(owner_)
    {}

    function setLiquidity(uint256 assets) external onlyOwner {
        liquidity = assets;
        emit LiquiditySet(assets);
    }

    function setDepositCap(uint256 assets) external onlyOwner {
        depositCap = assets;
        emit DepositCapSet(assets);
    }

    function setFees(uint256 depositBps, uint256 redeemBps) external onlyOwner {
        if (depositBps > BPS || redeemBps > BPS) revert FeeTooHigh();
        depositFeeBps = depositBps;
        redeemFeeBps = redeemBps;
        emit FeesSet(depositBps, redeemBps);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function maxDeposit(address receiver) public view override returns (uint256) {
        if (paused()) return 0;
        if (depositCap == UNLIMITED) return super.maxDeposit(receiver);
        uint256 held = totalAssets();
        return held >= depositCap ? 0 : depositCap - held;
    }

    function maxMint(address receiver) public view override returns (uint256) {
        if (paused()) return 0;
        if (depositCap == UNLIMITED) return super.maxMint(receiver);
        return convertToShares(maxDeposit(receiver));
    }

    function maxWithdraw(address owner) public view override returns (uint256) {
        if (paused()) return 0;
        return Math.min(previewRedeem(balanceOf(owner)), liquidity - _feeOnTotal(liquidity, redeemFeeBps));
    }

    function maxRedeem(address owner) public view override returns (uint256) {
        if (paused()) return 0;
        if (liquidity == UNLIMITED) return balanceOf(owner);
        return Math.min(balanceOf(owner), _convertToShares(liquidity, Math.Rounding.Floor));
    }

    function previewDeposit(uint256 assets) public view override returns (uint256) {
        return super.previewDeposit(assets - _feeOnTotal(assets, depositFeeBps));
    }

    function previewMint(uint256 shares) public view override returns (uint256) {
        uint256 assets = super.previewMint(shares);
        return assets + _feeOnRaw(assets, depositFeeBps);
    }

    function previewWithdraw(uint256 assets) public view override returns (uint256) {
        return super.previewWithdraw(assets + _feeOnRaw(assets, redeemFeeBps));
    }

    function previewRedeem(uint256 shares) public view override returns (uint256) {
        uint256 assets = super.previewRedeem(shares);
        return assets - _feeOnTotal(assets, redeemFeeBps);
    }

    // Like MetaMorpho, the four entry points skip the max checks and revert where the markets would.

    function deposit(uint256 assets, address receiver) public override returns (uint256 shares) {
        shares = previewDeposit(assets);
        _deposit(_msgSender(), receiver, assets, shares);
    }

    function mint(uint256 shares, address receiver) public override returns (uint256 assets) {
        assets = previewMint(shares);
        _deposit(_msgSender(), receiver, assets, shares);
    }

    function withdraw(uint256 assets, address receiver, address owner) public override returns (uint256 shares) {
        shares = previewWithdraw(assets);
        _withdraw(_msgSender(), receiver, owner, assets, shares);
    }

    function redeem(uint256 shares, address receiver, address owner) public override returns (uint256 assets) {
        assets = previewRedeem(shares);
        _withdraw(_msgSender(), receiver, owner, assets, shares);
    }

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares)
        internal
        override
        whenNotPaused
    {
        uint256 fee = _feeOnTotal(assets, depositFeeBps);
        if (depositCap != UNLIMITED && totalAssets() + assets - fee > depositCap) revert AllCapsReached();
        liquidity = Math.saturatingAdd(liquidity, assets - fee);
        super._deposit(caller, receiver, assets, shares);
        if (fee > 0) SafeERC20.safeTransfer(IERC20(asset()), owner(), fee);
    }

    function _withdraw(address caller, address receiver, address owner, uint256 assets, uint256 shares)
        internal
        override
        whenNotPaused
    {
        uint256 fee = _feeOnRaw(assets, redeemFeeBps);
        if (assets + fee > liquidity) revert NotEnoughLiquidity();
        if (liquidity != UNLIMITED) liquidity -= assets + fee;
        super._withdraw(caller, receiver, owner, assets, shares);
        if (fee > 0) SafeERC20.safeTransfer(IERC20(asset()), Ownable.owner(), fee);
    }

    /// The fee on `assets` that excludes it.
    function _feeOnRaw(uint256 assets, uint256 bps) private pure returns (uint256) {
        return assets.mulDiv(bps, BPS, Math.Rounding.Ceil);
    }

    /// The part of `assets` that is the fee, when `assets` includes it.
    function _feeOnTotal(uint256 assets, uint256 bps) private pure returns (uint256) {
        return assets.mulDiv(bps, bps + BPS, Math.Rounding.Ceil);
    }
}
