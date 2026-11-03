// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @notice A sandbox stand-in for a MetaMorpho vault. `liquidity` is what its markets can pay out
/// now and `depositCap` the most it holds; past either, it reverts with MetaMorpho's errors.
/// Assets sent to it straight raise the share price.
contract MockVault is ERC4626, Ownable {
    uint256 private constant UNLIMITED = type(uint256).max;

    /// @notice Assets that can leave now. Deposits add to it and withdrawals spend it.
    uint256 public liquidity = UNLIMITED;
    /// @notice The most assets the vault holds.
    uint256 public depositCap = UNLIMITED;

    event LiquiditySet(uint256 assets);
    event DepositCapSet(uint256 assets);

    error NotEnoughLiquidity();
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

    function maxDeposit(address) public view override returns (uint256) {
        if (depositCap == UNLIMITED) return UNLIMITED;
        uint256 held = totalAssets();
        return depositCap > held ? depositCap - held : 0;
    }

    function maxMint(address receiver) public view override returns (uint256) {
        if (depositCap == UNLIMITED) return UNLIMITED;
        return _convertToShares(maxDeposit(receiver), Math.Rounding.Floor);
    }

    function maxWithdraw(address owner) public view override returns (uint256) {
        return Math.min(previewRedeem(balanceOf(owner)), liquidity);
    }

    function maxRedeem(address owner) public view override returns (uint256) {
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

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        if (assets > maxDeposit(receiver)) revert AllCapsReached();
        liquidity = Math.saturatingAdd(liquidity, assets);
        super._deposit(caller, receiver, assets, shares);
    }

    function _withdraw(address caller, address receiver, address owner, uint256 assets, uint256 shares)
        internal
        override
    {
        if (assets > liquidity) revert NotEnoughLiquidity();
        if (liquidity != UNLIMITED) liquidity -= assets;
        super._withdraw(caller, receiver, owner, assets, shares);
    }
}
