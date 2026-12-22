// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IRollup} from "@aztec/core/interfaces/IRollup.sol";
import {IHaveVersion, IRegistry} from "@aztec/governance/interfaces/IRegistry.sol";
import {FeePool} from "@periphery/fee_pool/FeePool.sol";
import {RelayFunderFeePool} from "@periphery/relay_funder/RelayFunderFeePool.sol";
import {IFeePool} from "@periphery/interfaces/IFeePool.sol";
import {IRelayVault} from "@periphery/interfaces/IRelayVault.sol";
import {Errors} from "@periphery/Errors.sol";
import {MintableToken} from "@test/mocks/MintableToken.sol";
import {FPCFunderBase} from "./FPCFunderDAI.t.sol";

contract MockRelayVault is IRelayVault {
  IRollup public immutable ROLLUP;
  IERC20 public immutable AZTEC;

  bytes32 public lastApp;
  uint256 public lastAmount;

  constructor(IRollup _rollup, IERC20 _aztec) {
    ROLLUP = _rollup;
    AZTEC = _aztec;
  }

  function deposit(bytes32 _app, uint256 _amount) external {
    require(AZTEC.transferFrom(msg.sender, address(this), _amount), "transfer failed");
    lastApp = _app;
    lastAmount = _amount;
  }
}

contract RelayFunderFeePoolTest is FPCFunderBase {
  bytes32 internal constant APP = bytes32(uint256(0xF9C));
  uint256 internal constant POOL_MIN_FUNDABLE_BALANCE = 500e18;
  uint192 internal constant NO_RATE_CAP = type(uint192).max;

  FeePool internal pool;
  MockRelayVault internal vault;
  RelayFunderFeePool internal funder;

  function setUp() public override {
    super.setUp();
    registry.setCanonicalRollup(IHaveVersion(address(rollup)));
    pool = new FeePool(address(this), IERC20(FEE_ASSET));
    vault = new MockRelayVault(IRollup(address(rollup)), IERC20(FEE_ASSET));
    funder = _funder(vault, APP, pool, POOL_MIN_FUNDABLE_BALANCE);
    _appendSpender(NO_RATE_CAP);
  }

  function test_constructor_resolvesTheRollupItsFeeAssetAndTheVault() external view {
    assertEq(address(funder.ROLLUP()), address(rollup));
    assertEq(address(funder.FEE_ASSET()), FEE_ASSET);
    assertEq(address(funder.RELAY_VAULT()), address(vault));
    assertEq(funder.APP(), APP);
  }

  function test_constructor_revertsOnAZeroApp() external {
    vm.expectRevert(Errors.RelayFunder__ZeroApp.selector);
    _funder(vault, bytes32(0), pool, POOL_MIN_FUNDABLE_BALANCE);
  }

  function test_constructor_revertsOnAZeroMinimum() external {
    vm.expectRevert(Errors.RelayFunder__ZeroMinimumBalance.selector);
    _funder(vault, APP, pool, 0);
  }

  function test_constructor_revertsOnAVaultOfAnotherRollup() external {
    address otherRollup = makeAddr("otherRollup");
    MockRelayVault otherVault = new MockRelayVault(IRollup(otherRollup), IERC20(FEE_ASSET));
    vm.expectRevert(
      abi.encodeWithSelector(Errors.RelayFunder__VaultOfAnotherRollup.selector, otherRollup, address(rollup))
    );
    _funder(otherVault, APP, pool, POOL_MIN_FUNDABLE_BALANCE);
  }

  function test_constructor_revertsOnAPoolOfAnotherToken() external {
    MintableToken other = new MintableToken("Other", "OTHER", 18);
    FeePool otherPool = new FeePool(address(this), IERC20(address(other)));
    vm.expectRevert(
      abi.encodeWithSelector(Errors.RelayFunder__FeePoolTokenNotFeeAsset.selector, address(other), FEE_ASSET)
    );
    _funder(vault, APP, otherPool, POOL_MIN_FUNDABLE_BALANCE);
  }

  function test_depositAsRelayBalance_depositsThePoolFundsForTheApp() external {
    feeAsset.mint(address(pool), 10_000e18);

    vm.expectEmit(address(funder));
    emit RelayFunderFeePool.Funded(10_000e18);
    vm.prank(makeAddr("anyone"));
    uint256 amount = funder.depositAsRelayBalance();

    assertEq(amount, 10_000e18);
    assertEq(vault.lastApp(), APP);
    assertEq(vault.lastAmount(), 10_000e18);
    assertEq(feeAsset.balanceOf(address(vault)), 10_000e18);
  }

  function testFuzz_depositAsRelayBalance_depositsAllThePoolFunds(uint256 _poolBalance) external {
    _poolBalance = bound(_poolBalance, POOL_MIN_FUNDABLE_BALANCE, type(uint128).max);
    feeAsset.mint(address(pool), _poolBalance);

    assertEq(funder.fundableBalance(), _poolBalance);
    funder.depositAsRelayBalance();

    assertEq(feeAsset.balanceOf(address(vault)), _poolBalance);
    assertEq(feeAsset.balanceOf(address(pool)), 0);
    assertEq(feeAsset.balanceOf(address(funder)), 0);
  }

  function test_depositAsRelayBalance_spendsAtMostThePoolRateCap() external {
    _renounceTheFunder();
    uint192 rateCap = 2000e18;
    _appendSpender(rateCap);
    feeAsset.mint(address(pool), 10_000e18);

    assertEq(funder.fundableBalance(), rateCap);
    funder.depositAsRelayBalance();
    assertEq(feeAsset.balanceOf(address(pool)), 10_000e18 - rateCap);
    assertEq(funder.fundableBalance(), 0);

    vm.warp(block.timestamp + 12 hours);
    assertEq(funder.fundableBalance(), rateCap / 2);
  }

  function test_depositAsRelayBalance_revertsBelowTheMinimumAndSucceedsAtIt() external {
    feeAsset.mint(address(pool), POOL_MIN_FUNDABLE_BALANCE - 1);

    assertEq(funder.fundableBalance(), 0);
    vm.expectRevert(
      abi.encodeWithSelector(
        Errors.RelayFunder__BalanceBelowMinimum.selector, POOL_MIN_FUNDABLE_BALANCE - 1, POOL_MIN_FUNDABLE_BALANCE
      )
    );
    funder.depositAsRelayBalance();

    feeAsset.mint(address(pool), 1);
    funder.depositAsRelayBalance();
    assertEq(feeAsset.balanceOf(address(pool)), 0);
  }

  function test_depositAsRelayBalance_keepsTheFundsWhenTheDepositReverts() external {
    feeAsset.mint(address(pool), 10_000e18);
    bytes memory failure = abi.encodeWithSignature("DepositFailed()");
    vm.mockCallRevert(address(vault), abi.encodeWithSelector(IRelayVault.deposit.selector), failure);

    vm.expectRevert(failure);
    funder.depositAsRelayBalance();
    assertEq(feeAsset.balanceOf(address(pool)), 10_000e18);
    assertEq(funder.fundableBalance(), 10_000e18);

    vm.clearMockedCalls();
    funder.depositAsRelayBalance();
    assertEq(feeAsset.balanceOf(address(pool)), 0);
  }

  function test_depositAsRelayBalance_revertsWhenTheRollupIsNotCanonical() external {
    feeAsset.mint(address(pool), 10_000e18);
    _replaceTheCanonicalRollup();

    assertEq(funder.fundableBalance(), 0);
    vm.expectRevert(Errors.RelayFunder__RollupNotCanonical.selector);
    funder.depositAsRelayBalance();
    assertEq(feeAsset.balanceOf(address(pool)), 10_000e18);
  }

  function test_twoFundersShareAPoolByTheirRateCaps() external {
    _renounceTheFunder();
    RelayFunderFeePool second = _funder(vault, bytes32(uint256(0x5EC)), pool, POOL_MIN_FUNDABLE_BALANCE);
    _appendSpender(address(funder), 600e18);
    _appendSpender(address(second), 2000e18);
    feeAsset.mint(address(pool), 10_000e18);

    funder.depositAsRelayBalance();
    second.depositAsRelayBalance();

    assertEq(feeAsset.balanceOf(address(vault)), 2600e18);
    assertEq(feeAsset.balanceOf(address(pool)), 7400e18);
  }

  function test_renounce_removesTheFunderFromThePoolWhenTheRollupIsNotCanonical() external {
    feeAsset.mint(address(pool), 10_000e18);
    _replaceTheCanonicalRollup();

    vm.prank(makeAddr("anyone"));
    funder.renounce();

    assertEq(pool.spenders().length, 0);
    assertEq(pool.available(address(funder)), 0);
  }

  function test_renounce_returnsTheFeeAssetSentToTheFunderToThePool() external {
    feeAsset.mint(address(pool), 10_000e18);
    feeAsset.mint(address(funder), 2000e18);
    _replaceTheCanonicalRollup();

    funder.renounce();

    assertEq(feeAsset.balanceOf(address(funder)), 0);
    assertEq(feeAsset.balanceOf(address(pool)), 12_000e18);
  }

  function test_renounce_revertsWhileTheRollupIsCanonical() external {
    vm.expectRevert(Errors.RelayFunder__RollupStillCanonical.selector);
    funder.renounce();
    assertEq(pool.spenders().length, 1);
  }

  function _funder(MockRelayVault _vault, bytes32 _app, FeePool _pool, uint256 _minFundableBalance)
    internal
    returns (RelayFunderFeePool)
  {
    return new RelayFunderFeePool(
      IRegistry(address(registry)), ROLLUP_VERSION, IRelayVault(address(_vault)), _app, _pool, _minFundableBalance
    );
  }

  function _appendSpender(uint192 _amountPerPeriod) internal {
    _appendSpender(address(funder), _amountPerPeriod);
  }

  function _appendSpender(address _spender, uint192 _amountPerPeriod) internal {
    pool.append(
      IFeePool.SpenderConfig({
        spender: _spender,
        idleTimeout: 90 days,
        reserve: 0,
        activeUntil: type(uint64).max,
        amountPerPeriod: _amountPerPeriod,
        period: 1 days
      }),
      0
    );
  }

  function _renounceTheFunder() internal {
    vm.prank(address(funder));
    pool.renounce();
  }

  function _replaceTheCanonicalRollup() internal {
    registry.setCanonicalRollup(IHaveVersion(makeAddr("newRollup")));
  }
}
