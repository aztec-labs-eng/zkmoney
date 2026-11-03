// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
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

    function test_depositCapBoundsWhatCanEnter() external {
        _eq(vault.maxDeposit(USER), MAX);
        vault.setDepositCap(140e18);
        _eq(vault.maxDeposit(USER), 40e18);
        _eq(vault.maxMint(USER), vault.convertToShares(40e18));

        asset.mint(USER, 41e18);
        vm.prank(USER);
        asset.approve(address(vault), 41e18);
        vm.expectRevert(abi.encodeWithSelector(MockVault.AllCapsReached.selector));
        vm.prank(USER);
        vault.deposit(41e18, USER);

        vault.setDepositCap(100e18);
        _eq(vault.maxDeposit(USER), 0);
        vault.setDepositCap(0);
        _eq(vault.maxDeposit(USER), 0);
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

    function test_onlyTheOwnerTurnsTheKnobs() external {
        bytes memory unauthorized = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, USER);
        vm.expectRevert(unauthorized);
        vm.prank(USER);
        vault.setLiquidity(0);
        vm.expectRevert(unauthorized);
        vm.prank(USER);
        vault.setDepositCap(0);
    }

    function _deposit(uint256 assets) private {
        asset.mint(USER, assets);
        vm.prank(USER);
        asset.approve(address(vault), assets);
        vm.prank(USER);
        vault.deposit(assets, USER);
    }

    function _eq(uint256 actual, uint256 expected) private pure {
        require(actual == expected, "values differ");
    }
}
