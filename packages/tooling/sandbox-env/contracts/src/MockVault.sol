// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @notice A sandbox stand-in for a MetaMorpho vault. `liquidity` is what its markets can pay out
/// now; past it a withdrawal reverts as MetaMorpho's does. Paused, it takes and pays out nothing.
/// Assets sent to it straight raise the share price.
contract MockVault is ERC4626, Ownable, Pausable {
    uint256 private constant UNLIMITED = type(uint256).max;

    /// @notice Assets that can leave now. Deposits add to it and withdrawals spend it.
    uint256 public liquidity = UNLIMITED;

    event LiquiditySet(uint256 assets);

    error NotEnoughLiquidity();

    constructor(IERC20 asset_, string memory name_, string memory symbol_, address owner_)
        ERC20(name_, symbol_)
        ERC4626(asset_)
        Ownable(owner_)
    {}

    function setLiquidity(uint256 assets) external onlyOwner {
        liquidity = assets;
        emit LiquiditySet(assets);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function maxDeposit(address receiver) public view override returns (uint256) {
        return paused() ? 0 : super.maxDeposit(receiver);
    }

    function maxMint(address receiver) public view override returns (uint256) {
        return paused() ? 0 : super.maxMint(receiver);
    }

    function maxWithdraw(address owner) public view override returns (uint256) {
        return paused() ? 0 : Math.min(previewRedeem(balanceOf(owner)), liquidity);
    }

    function maxRedeem(address owner) public view override returns (uint256) {
        if (paused()) return 0;
        if (liquidity == UNLIMITED) return balanceOf(owner);
        return Math.min(balanceOf(owner), _convertToShares(liquidity, Math.Rounding.Floor));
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
        liquidity = Math.saturatingAdd(liquidity, assets);
        super._deposit(caller, receiver, assets, shares);
    }

    function _withdraw(address caller, address receiver, address owner, uint256 assets, uint256 shares)
        internal
        override
        whenNotPaused
    {
        if (assets > liquidity) revert NotEnoughLiquidity();
        if (liquidity != UNLIMITED) liquidity -= assets;
        super._withdraw(caller, receiver, owner, assets, shares);
    }
}
