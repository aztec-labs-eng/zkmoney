// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {console2} from "forge-std/console2.sol";
import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {MessageHashUtils} from "@oz/utils/cryptography/MessageHashUtils.sol";
import {IUniversalRouter} from "@uniswap/universal-router/contracts/interfaces/IUniversalRouter.sol";
import {IWETH9} from "@uniswap/v4-periphery/src/interfaces/external/IWETH9.sol";
import {OxidePortal} from "@core/OxidePortal.sol";
import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {DAI, USDC, USDT} from "@periphery/MainnetAddresses.sol";
import {THREE_POOL, POOL3_DAI_IDX, POOL3_USDC_IDX, POOL3_USDT_IDX} from "@periphery/ThreePoolLib.sol";
import {IMakerPsm} from "@periphery/interfaces/IMakerPsm.sol";
import {MultiStepExecutor} from "@periphery/MultiStepExecutor.sol";
import {RecoveryCommitmentLib} from "@periphery/RecoveryCommitmentLib.sol";
import {CurveAdapter} from "@periphery/adapters/CurveAdapter.sol";
import {MakerPsmAdapter} from "@periphery/adapters/MakerPsmAdapter.sol";
import {UniswapV3Adapter} from "@periphery/adapters/UniswapV3Adapter.sol";
import {WethAdapter} from "@periphery/adapters/WethAdapter.sol";
import {OxidePortalBase} from "@test/core/OxidePortalBase.t.sol";
import {MainnetForkFixture} from "@test/fork/MainnetForkFixture.sol";
import {AccountSignatures} from "@test/helpers/AccountSignatures.sol";
import {MultiStepExecutorHelpers} from "@test/periphery/MultiStepExecutorTestBase.sol";

/// Reads what the adapters hold when it gets control.
contract PayoutObserver {
  address[] internal adapters;
  uint256 public held;
  bool public called;

  constructor(address[] memory _adapters) {
    adapters = _adapters;
  }

  receive() external payable {
    called = true;
    for (uint256 i = 0; i < adapters.length; i++) {
      held += USDC.balanceOf(adapters[i]) + USDT.balanceOf(adapters[i]) + adapters[i].balance;
      // The PSM adapter keeps DAI dust below one USDC unit.
      held += DAI.balanceOf(adapters[i]) / 1e12;
    }
  }
}

/// The wallet's payouts with a gas share: the payout's lane, then the ETH.
contract MultiStepExecutorPayoutsForkTest is MainnetForkFixture, MultiStepExecutorHelpers {
  address internal constant UNIVERSAL_ROUTER = 0x66a9893cC07D91D95644AEDD05D03f95e1dBA8Af;
  address internal constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
  address internal constant LITE_PSM_USDC = 0xf6e72Db5454dd049d0788e411b06CfAF16853042;
  uint24 internal constant POOL_FEE_500 = 500;

  uint256 internal constant AMOUNT = 2500e18;
  uint256 internal constant FEE = 0.1e18;
  uint256 internal constant TIP = 5e18;
  uint256 internal constant GAS_DAI = 50e18;
  uint256 internal constant PAID = AMOUNT - TIP - FEE - GAS_DAI;
  uint256 internal constant GAS_USDC_MIN_OUT = 49.5e6;
  uint256 internal constant GAS_ETH_MIN_OUT = 0.025e18;
  uint256 internal constant GAS_ETH_MIN_OUT_TOO_HIGH = 0.03e18;
  uint256 internal constant GAS_ETH_BAND_HIGH = 0.0275e18;
  uint256 internal constant USDT_MIN_OUT = 2410e6;

  uint256 internal constant DAI_GAS_CEILING = 760_000;
  uint256 internal constant USDC_GAS_CEILING = 960_000;
  uint256 internal constant USDT_GAS_CEILING = 960_000;

  uint256 internal constant RECOVERY_KEY = uint256(keccak256("recovery-key"));
  bytes32 internal constant RECOVERY_SALT = keccak256("recovery-salt");

  OxidePortal internal daiPortal;
  MultiStepExecutor internal executor;
  CurveAdapter internal curveAdapter;
  MakerPsmAdapter internal psmAdapter;
  UniswapV3Adapter internal uniswapV3Adapter;
  WethAdapter internal wethAdapter;

  address internal relayer = makeAddr("relayer");
  address internal feeJar = makeAddr("feeJar");
  address internal recipient = makeAddr("recipient");
  address internal recoveryRecipient = makeAddr("recoveryRecipient");

  function setUp() public override(OxidePortalBase) {
    _selectMainnetFork();
    super.setUp();
    _registerSigner();

    daiPortal = _buildPortal(address(DAI));
    executor = new MultiStepExecutor();
    curveAdapter = new CurveAdapter();
    psmAdapter = new MakerPsmAdapter();
    uniswapV3Adapter = new UniswapV3Adapter(IUniversalRouter(UNIVERSAL_ROUTER));
    wethAdapter = new WethAdapter(IWETH9(WETH));
  }

  function test_GivenADaiPayoutWithAGasShare_WhenRelayed_ThenDaiAndEthToTheRecipient() external {
    uint256 gasUsed = _relay(_daiPayload(recipient, GAS_ETH_MIN_OUT));
    console2.log("fork: DAI payout with a gas share, portal withdraw gas:", gasUsed);

    assertEq(DAI.balanceOf(recipient), PAID);
    assertLe(gasUsed, DAI_GAS_CEILING);
    _assertGasSharePaid();
  }

  function test_GivenAUsdcPayoutWithAGasShare_WhenRelayed_ThenUsdcAndEthToTheRecipient() external {
    uint256 gasUsed = _relay(_usdcPayload(recipient, GAS_ETH_MIN_OUT));
    console2.log("fork: USDC payout with a gas share, portal withdraw gas:", gasUsed);

    assertEq(USDC.balanceOf(recipient), PAID / 1e12);
    assertLe(gasUsed, USDC_GAS_CEILING);
    _assertGasSharePaid();
  }

  function test_GivenAUsdtPayoutWithAGasShare_WhenRelayed_ThenUsdtAndEthToTheRecipient() external {
    uint256 gasUsed = _relay(_usdtPayload(recipient, GAS_ETH_MIN_OUT));
    console2.log("fork: USDT payout with a gas share, portal withdraw gas:", gasUsed);

    assertGt(USDT.balanceOf(recipient), USDT_MIN_OUT);
    assertLt(USDT.balanceOf(recipient), 2470e6);
    assertLe(gasUsed, USDT_GAS_CEILING);
    _assertGasSharePaid();
  }

  /// A recipient that gets control could sweep whatever an adapter holds.
  function test_GivenAGasShare_WhenTheRecipientGetsControl_ThenNoAdapterHoldsFunds() external {
    address[] memory adapters = new address[](4);
    adapters[0] = address(psmAdapter);
    adapters[1] = address(curveAdapter);
    adapters[2] = address(uniswapV3Adapter);
    adapters[3] = address(wethAdapter);

    for (uint256 i = 0; i < 3; i++) {
      PayoutObserver observer = new PayoutObserver(adapters);
      MultiStepExecutor.UserPayload memory userPayload = i == 0
        ? _daiPayload(address(observer), GAS_ETH_MIN_OUT)
        : i == 1 ? _usdcPayload(address(observer), GAS_ETH_MIN_OUT) : _usdtPayload(address(observer), GAS_ETH_MIN_OUT);
      _relay(userPayload);
      assertTrue(observer.called());
      assertEq(observer.held(), 0);
    }
  }

  function test_GivenAMissedEthMinimum_WhenRecovered_ThenNoLaneIsPaidAndTheDaiGoesToTheRecoveryRecipient() external {
    _assertRevertsThenRecovers(
      _usdcPayload(recipient, GAS_ETH_MIN_OUT_TOO_HIGH), abi.encodeWithSignature("V3TooLittleReceived()")
    );
  }

  function test_GivenAMissedPayoutMinimum_WhenRecovered_ThenTheDaiGoesToTheRecoveryRecipient() external {
    MultiStepExecutor.UserPayload memory userPayload = _payoutPayload(
      address(curveAdapter), _steps(_curveStep(POOL3_USDT_IDX, 2600e6, recipient)), _transfers(FEE, feeJar)
    );
    _assertRevertsThenRecovers(userPayload, "Exchange resulted in fewer coins than expected");
  }

  function _daiPayload(address _recipient, uint256 _ethMinOut)
    internal
    view
    returns (MultiStepExecutor.UserPayload memory)
  {
    return _payoutPayload(
      address(psmAdapter),
      _steps(_psmStep(GAS_USDC_MIN_OUT, address(uniswapV3Adapter)), _swapStep(_ethMinOut), _unwrapStep(_recipient)),
      _lanes(_recipient)
    );
  }

  function _usdcPayload(address _recipient, uint256 _ethMinOut)
    internal
    view
    returns (MultiStepExecutor.UserPayload memory)
  {
    return _payoutPayload(
      address(curveAdapter),
      _steps(
        _psmStep(PAID / 1e12, _recipient),
        _curveStep(POOL3_USDC_IDX, GAS_USDC_MIN_OUT, address(uniswapV3Adapter)),
        _swapStep(_ethMinOut),
        _unwrapStep(_recipient)
      ),
      _lanes(address(psmAdapter))
    );
  }

  function _usdtPayload(address _recipient, uint256 _ethMinOut)
    internal
    view
    returns (MultiStepExecutor.UserPayload memory)
  {
    return _payoutPayload(
      address(psmAdapter),
      _steps(
        _curveStep(POOL3_USDT_IDX, USDT_MIN_OUT, _recipient),
        _psmStep(GAS_USDC_MIN_OUT, address(uniswapV3Adapter)),
        _swapStep(_ethMinOut),
        _unwrapStep(_recipient)
      ),
      _lanes(address(curveAdapter))
    );
  }

  /// The fee, then the payout's lane. The gas share is the remainder.
  function _lanes(address _payoutLane) internal view returns (MultiStepExecutor.Transfer[] memory lanes) {
    lanes = new MultiStepExecutor.Transfer[](2);
    lanes[0] = MultiStepExecutor.Transfer({amount: FEE, recipient: feeJar});
    lanes[1] = MultiStepExecutor.Transfer({amount: PAID, recipient: _payoutLane});
  }

  function _payoutPayload(
    address _remainderRecipient,
    MultiStepExecutor.Step[] memory _stepList,
    MultiStepExecutor.Transfer[] memory _transferList
  ) internal pure returns (MultiStepExecutor.UserPayload memory) {
    bytes32 commitment = RecoveryCommitmentLib.deriveRecoveryCommitment(RECOVERY_SALT, vm.addr(RECOVERY_KEY));
    return _payload(TIP, commitment, _remainderRecipient, _transferList, _stepList);
  }

  function _psmStep(uint256 _minOut, address _to) internal view returns (MultiStepExecutor.Step memory) {
    return MultiStepExecutor.Step({
      target: address(psmAdapter),
      data: abi.encodeCall(MakerPsmAdapter.psmBuyGem, (IMakerPsm(LITE_PSM_USDC), MAX, _minOut, _to))
    });
  }

  function _curveStep(int128 _coin, uint256 _minOut, address _to)
    internal
    view
    returns (MultiStepExecutor.Step memory)
  {
    return MultiStepExecutor.Step({
      target: address(curveAdapter),
      data: abi.encodeCall(CurveAdapter.curveExchange, (THREE_POOL, POOL3_DAI_IDX, _coin, MAX, _minOut, _to))
    });
  }

  function _swapStep(uint256 _minOut) internal view returns (MultiStepExecutor.Step memory) {
    bytes memory path = abi.encodePacked(address(USDC), POOL_FEE_500, WETH);
    return MultiStepExecutor.Step({
      target: address(uniswapV3Adapter),
      data: abi.encodeCall(UniswapV3Adapter.uniswapV3ExactIn, (path, MAX, _minOut, address(wethAdapter)))
    });
  }

  function _unwrapStep(address _to) internal view returns (MultiStepExecutor.Step memory) {
    return
      MultiStepExecutor.Step({target: address(wethAdapter), data: abi.encodeCall(WethAdapter.unwrapWeth, (MAX, _to))});
  }

  function _relayArgs(MultiStepExecutor.UserPayload memory _userPayload)
    internal
    returns (IOxidePortal.WithdrawArgs memory args)
  {
    args = _withdrawArgsFor(
      daiPortal, address(executor), AMOUNT, 0, abi.encode(_userPayload), abi.encodePacked(relayer)
    );
    deal(address(DAI), address(daiPortal), AMOUNT);
  }

  function _relay(MultiStepExecutor.UserPayload memory _userPayload) internal returns (uint256 gasUsed) {
    IOxidePortal.WithdrawArgs memory args = _relayArgs(_userPayload);
    vm.prank(relayer);
    uint256 before = gasleft();
    daiPortal.withdraw(args);
    gasUsed = before - gasleft();
  }

  function _assertGasSharePaid() internal view {
    assertGe(recipient.balance, GAS_ETH_MIN_OUT);
    assertLt(recipient.balance, GAS_ETH_BAND_HIGH);
    assertEq(DAI.balanceOf(relayer), TIP);
    assertEq(DAI.balanceOf(feeJar), FEE);
    assertEq(DAI.balanceOf(address(daiPortal)), 0);
  }

  function _assertRevertsThenRecovers(MultiStepExecutor.UserPayload memory _userPayload, bytes memory _revertData)
    internal
  {
    IOxidePortal.WithdrawArgs memory args = _relayArgs(_userPayload);
    vm.prank(relayer);
    vm.expectRevert(_revertData);
    daiPortal.withdraw(args);
    assertFalse(daiPortal.$isWithdrawalSpent(args.withdrawalId), "the withdrawal stays pending");

    bytes32 digest =
      keccak256(abi.encode(address(executor), block.chainid, args.withdrawalId, recoveryRecipient, block.timestamp));
    bytes memory signature = AccountSignatures.k1(RECOVERY_KEY, MessageHashUtils.toEthSignedMessageHash(digest));
    executor.recover(
      daiPortal, args, RECOVERY_SALT, vm.addr(RECOVERY_KEY), signature, recoveryRecipient, block.timestamp
    );

    assertTrue(daiPortal.$isWithdrawalSpent(args.withdrawalId));
    assertEq(DAI.balanceOf(recoveryRecipient), AMOUNT);
    assertEq(DAI.balanceOf(relayer), 0);
    assertEq(USDC.balanceOf(recipient) + USDT.balanceOf(recipient) + recipient.balance, 0);
  }
}
