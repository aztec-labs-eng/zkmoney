// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Hash} from "@aztec/core/libraries/crypto/Hash.sol";
import {DataStructures} from "@aztec/core/libraries/DataStructures.sol";
import {OxidePortal} from "@core/OxidePortal.sol";
import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {CurveAdapter} from "@periphery/adapters/CurveAdapter.sol";
import {MakerPsmAdapter} from "@periphery/adapters/MakerPsmAdapter.sol";
import {UniswapV3Adapter} from "@periphery/adapters/UniswapV3Adapter.sol";
import {WethAdapter} from "@periphery/adapters/WethAdapter.sol";
import {IOxideAccountFactory} from "@periphery/interfaces/IOxideAccountFactory.sol";
import {DAI, LITE_PSM_USDC, UNIVERSAL_ROUTER, USDC, WETH} from "@periphery/MainnetAddresses.sol";
import {MultiStepExecutor} from "@periphery/MultiStepExecutor.sol";
import {THREE_POOL, POOL3_DAI_IDX} from "@periphery/ThreePoolLib.sol";
import {OxidePortalBase} from "@test/core/OxidePortalBase.t.sol";
import {MultiStepExecutorHelpers} from "@test/periphery/MultiStepExecutorTestBase.sol";
import {RelayForkFixture} from "@test/relay/RelayForkFixture.sol";
import {RelaySpec} from "@test/relay/RelayHarness.sol";

/// A withdrawal through the relay: the portal's message is the request's precondition, aztec-relay's withdrawer
/// rebuilds the portal call from the packed args, and the executor pays the route out on mainnet's contracts.
abstract contract WithdrawalRelayFixture is RelayForkFixture, MultiStepExecutorHelpers {
  bytes4 internal constant WITHDRAW_SELECTOR = bytes4(keccak256("withdraw()"));
  uint24 internal constant POOL_FEE_500 = 500;
  /// The protocol fee of a withdrawal. The payload pays it to the fee jar as a transfer, and tips no relayer.
  uint256 internal constant WITHDRAWAL_FEE = 0.2e18;

  MultiStepExecutor internal executor;
  CurveAdapter internal curveAdapter;
  MakerPsmAdapter internal psmAdapter;
  UniswapV3Adapter internal uniswapV3Adapter;
  WethAdapter internal wethAdapter;

  address internal feeJar = makeAddr("relay.feeJar");
  address internal recipient = makeAddr("relay.recipient");

  /// What a relayed withdrawal must leave: more than `floor` of `token` at `holder`, and ETH at the recipient.
  struct Outcome {
    IERC20 token;
    address holder;
    uint256 floor;
    bool eth;
  }

  Outcome internal outcome;

  function setUp() public virtual override(OxidePortalBase, RelayForkFixture) {
    RelayForkFixture.setUp();
    executor = new MultiStepExecutor();
    curveAdapter = new CurveAdapter();
    psmAdapter = new MakerPsmAdapter();
    uniswapV3Adapter = new UniswapV3Adapter(UNIVERSAL_ROUTER);
    wethAdapter = new WethAdapter(WETH);
  }

  function _relayHeld() internal view override returns (bool) {
    if (address(outcome.token) != address(0) && outcome.token.balanceOf(outcome.holder) <= outcome.floor) {
      return false;
    }
    return !outcome.eth || recipient.balance > 0;
  }

  /// The relay of a withdrawal of `_amount` from `_portal`, paid out as `_userPayload` says. The portal's message is
  /// the precondition, and the relayer finalizes it at the checkpoint the next proof covers.
  function _withdrawal(OxidePortal _portal, uint256 _amount, MultiStepExecutor.UserPayload memory _userPayload)
    internal
    returns (RelaySpec memory spec)
  {
    bytes memory userPayload = abi.encode(_userPayload);
    bytes memory relayerPayload = abi.encodePacked(feeJar);
    bytes32 withdrawalId = keccak256(abi.encode("relay.withdrawal", withdrawalCount++));
    uint256 randomness = uint256(keccak256(abi.encode("relay.randomness", withdrawalId)));

    spec.target = oxideWithdrawer;
    spec.selector = WITHDRAW_SELECTOR;
    // Portal, executor, amount, prover tip, randomness, the user's L2 signature, then the two payloads.
    spec.args = abi.encodePacked(
      address(_portal),
      address(executor),
      uint128(_amount),
      uint128(0),
      randomness,
      keccak256("relay.signature.r"),
      keccak256("relay.signature.s"),
      uint16(userPayload.length),
      userPayload,
      uint16(relayerPayload.length),
      relayerPayload
    );
    spec.preconditionLeaf = _withdrawalLeaf(_portal, _amount, Hash.sha256ToField(userPayload), randomness);

    (uint256 checkpoint, bytes32 archive) = _nextCheckpoint();
    (uint8 v, bytes32 r, bytes32 s) =
      vm.sign(TEST_TEE_PK, _teeWithdrawalFinalDigest(archive, withdrawalId, spec.preconditionLeaf));
    spec.finalization = new bytes32[](4);
    spec.finalization[0] = bytes32(checkpoint);
    spec.finalization[1] = withdrawalId;
    spec.finalization[2] = r;
    spec.finalization[3] = bytes32(uint256(s) | uint256(v - 27) << 255);
  }

  /// The Outbox leaf of the portal's withdraw message.
  function _withdrawalLeaf(OxidePortal _portal, uint256 _amount, bytes32 _userPayloadHash, uint256 _randomness)
    internal
    view
    returns (bytes32)
  {
    return Hash.sha256ToField(
      DataStructures.L2ToL1Msg({
        sender: DataStructures.L2Actor({actor: L2_TOKEN, version: ROLLUP_VERSION}),
        recipient: DataStructures.L1Actor({actor: address(_portal), chainId: block.chainid}),
        content: Hash.sha256ToField(
          abi.encodeWithSignature(
            "withdraw(address,bytes32,uint256,uint256,uint256)",
            address(executor),
            _userPayloadHash,
            _amount,
            uint256(0),
            _randomness
          )
        )
      })
    );
  }

  /// A payload that tips no relayer: the request pays the relayer on L2.
  function _tipless(
    address _remainderRecipient,
    MultiStepExecutor.Transfer[] memory _transferList,
    MultiStepExecutor.Step[] memory _stepList
  ) internal pure returns (MultiStepExecutor.UserPayload memory) {
    return _payload(0, _recoveryCommitment("relay.withdrawal"), _remainderRecipient, _transferList, _stepList);
  }

  function _feeOnly(uint256 _amount) internal view returns (MultiStepExecutor.Transfer[] memory) {
    return _transfers(_amount, feeJar);
  }

  /// The fee, then a lane of `_amount`. What is left is the remainder's.
  function _feeAndLane(uint256 _amount, address _lane)
    internal
    view
    returns (MultiStepExecutor.Transfer[] memory lanes)
  {
    lanes = new MultiStepExecutor.Transfer[](2);
    lanes[0] = MultiStepExecutor.Transfer({amount: WITHDRAWAL_FEE, recipient: feeJar});
    lanes[1] = MultiStepExecutor.Transfer({amount: _amount, recipient: _lane});
  }

  function _psmStep(uint256 _minOut, address _to) internal view returns (MultiStepExecutor.Step memory) {
    return MultiStepExecutor.Step({
      target: address(psmAdapter), data: abi.encodeCall(MakerPsmAdapter.psmBuyGem, (LITE_PSM_USDC, MAX, _minOut, _to))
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

  /// USDC to WETH on Uniswap V3's 0.05% pool, paid to the WETH adapter.
  function _swapStep(uint256 _minOut) internal view returns (MultiStepExecutor.Step memory) {
    bytes memory path = abi.encodePacked(address(USDC), POOL_FEE_500, address(WETH));
    return MultiStepExecutor.Step({
      target: address(uniswapV3Adapter),
      data: abi.encodeCall(UniswapV3Adapter.uniswapV3ExactIn, (path, MAX, _minOut, address(wethAdapter)))
    });
  }

  function _unwrapStep(address _to) internal view returns (MultiStepExecutor.Step memory) {
    return
      MultiStepExecutor.Step({target: address(wethAdapter), data: abi.encodeCall(WethAdapter.unwrapWeth, (MAX, _to))});
  }

  function _setupInbox() internal virtual override(OxidePortalBase, RelayForkFixture) {
    RelayForkFixture._setupInbox();
  }

  function _setupOutbox() internal virtual override(OxidePortalBase, RelayForkFixture) {
    RelayForkFixture._setupOutbox();
  }

  function _deployAccountFactory()
    internal
    virtual
    override(OxidePortalBase, RelayForkFixture)
    returns (IOxideAccountFactory)
  {
    return RelayForkFixture._deployAccountFactory();
  }
}
