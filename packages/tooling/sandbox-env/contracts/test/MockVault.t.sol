// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {MockVault} from "../src/MockVault.sol";

interface Vm {
    function expectRevert(bytes calldata revertData) external;
    function prank(address sender) external;
}

contract Asset is ERC20("Asset", "AST") {
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract MockVaultTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant MAX = type(uint256).max;
    address private constant USER = address(0xA11CE);

    Asset private asset;
    MockVault private vault;

    function setUp() external {
        asset = new Asset();
        vault = new MockVault(asset, "Sandbox Vault", "svDAI", address(this));
        _deposit(100e18);
    }

    function test_liquidityBoundsWhatCanLeaveAndRevertsLikeMetaMorphoPastIt() external {
        _eq(vault.maxRedeem(USER), 100e18);
        vault.setLiquidity(30e18);
        _eq(vault.maxWithdraw(USER), 30e18);
        _eq(vault.maxRedeem(USER), 30e18);

        vm.expectRevert(abi.encodeWithSelector(MockVault.NotEnoughLiquidity.selector));
        vm.prank(USER);
        vault.redeem(31e18, USER, USER);

        vm.prank(USER);
        vault.redeem(30e18, USER, USER);
        _eq(vault.maxRedeem(USER), 0);
        _eq(asset.balanceOf(USER), 30e18);

        _deposit(5e18);
        _eq(vault.maxWithdraw(USER), 5e18);

        vault.setLiquidity(MAX);
        uint256 shares = vault.balanceOf(USER);
        _eq(vault.maxRedeem(USER), shares);
        vm.prank(USER);
        vault.redeem(shares, USER, USER);
        _eq(vault.balanceOf(USER), 0);
    }

    function test_pausedTakesAndPaysOutNothingUntilUnpaused() external {
        vault.pause();
        _eq(vault.maxDeposit(USER), 0);
        _eq(vault.maxMint(USER), 0);
        _eq(vault.maxWithdraw(USER), 0);
        _eq(vault.maxRedeem(USER), 0);

        asset.mint(USER, 1e18);
        vm.prank(USER);
        asset.approve(address(vault), 1e18);
        vm.expectRevert(abi.encodeWithSelector(Pausable.EnforcedPause.selector));
        vm.prank(USER);
        vault.deposit(1e18, USER);
        vm.expectRevert(abi.encodeWithSelector(Pausable.EnforcedPause.selector));
        vm.prank(USER);
        vault.redeem(1e18, USER, USER);

        vault.unpause();
        _eq(vault.maxDeposit(USER), MAX);
        vm.prank(USER);
        vault.redeem(1e18, USER, USER);
        _eq(asset.balanceOf(USER), 2e18);
    }

    function test_assetsSentToTheVaultRaiseTheSharePrice() external {
        uint256 shares = vault.balanceOf(USER);
        _eq(vault.convertToAssets(shares), 100e18);
        asset.mint(address(vault), 10e18);
        uint256 worth = vault.convertToAssets(shares);
        require(worth > 109e18 && worth <= 110e18, "share price did not rise");
        vm.prank(USER);
        _eq(vault.redeem(shares, USER, USER), worth);
    }

    function test_feesComeOutOfWhatEntersAndLeavesGoToTheOwnerAndThePreviewsQuoteThem() external {
        vault.setFees(100, 50);
        uint256 kept = asset.balanceOf(address(this));

        uint256 quoted = vault.previewDeposit(10e18);
        uint256 shares = _deposit(10e18);
        _eq(shares, quoted);
        _eq(shares, vault.convertToShares(10e18 - 99009900990099010));
        _eq(asset.balanceOf(address(this)) - kept, 99009900990099010);

        kept = asset.balanceOf(address(this));
        uint256 gross = vault.convertToAssets(shares);
        quoted = vault.previewRedeem(shares);
        vm.prank(USER);
        uint256 paid = vault.redeem(shares, USER, USER);
        _eq(paid, quoted);
        require(paid < gross, "no redeem fee");
        _eq(asset.balanceOf(address(this)) - kept, gross - paid);

        vm.expectRevert(abi.encodeWithSelector(MockVault.FeeTooHigh.selector));
        vault.setFees(10_001, 0);
    }

    function test_theDepositCapBoundsDepositsAndMintsAndTheirMaximums() external {
        vault.setDepositCap(130e18);
        _eq(vault.maxDeposit(USER), 30e18);
        uint256 shares = vault.maxMint(USER);
        _eq(shares, vault.convertToShares(30e18));

        uint256 assets = vault.previewMint(shares);
        asset.mint(USER, assets);
        vm.prank(USER);
        asset.approve(address(vault), assets);
        vm.prank(USER);
        vault.mint(shares, USER);
        _eq(vault.maxDeposit(USER), 0);
        _eq(vault.maxMint(USER), 0);

        asset.mint(USER, 1);
        vm.prank(USER);
        asset.approve(address(vault), 1);
        vm.expectRevert(abi.encodeWithSelector(MockVault.AllCapsReached.selector));
        vm.prank(USER);
        vault.deposit(1, USER);
    }

    function test_onlyTheOwnerTurnsTheKnobs() external {
        bytes memory unauthorized = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, USER);
        vm.expectRevert(unauthorized);
        vm.prank(USER);
        vault.setLiquidity(0);
        vm.expectRevert(unauthorized);
        vm.prank(USER);
        vault.setFees(1, 1);
        vm.expectRevert(unauthorized);
        vm.prank(USER);
        vault.pause();
        vault.pause();
        vm.expectRevert(unauthorized);
        vm.prank(USER);
        vault.unpause();
    }

    function _deposit(uint256 assets) private returns (uint256) {
        asset.mint(USER, assets);
        vm.prank(USER);
        asset.approve(address(vault), assets);
        vm.prank(USER);
        return vault.deposit(assets, USER);
    }

    function _eq(uint256 actual, uint256 expected) private pure {
        require(actual == expected, "values differ");
    }
}
