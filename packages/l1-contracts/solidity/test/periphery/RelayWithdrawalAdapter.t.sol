// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;
import {console2} from "forge-std/console2.sol";
import {IERC20Errors} from "@oz/interfaces/draft-IERC6093.sol";

import {Hash} from "@aztec/core/libraries/crypto/Hash.sol";
import {SafeCast} from "@oz/utils/math/SafeCast.sol";

import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {Errors as CoreErrors} from "@core/lib/Errors.sol";
import {Errors} from "@periphery/Errors.sol";
import {MultiStepExecutor} from "@periphery/MultiStepExecutor.sol";
import {RelayWithdrawalAdapter} from "@periphery/RelayWithdrawalAdapter.sol";

import {PlainRelayedExit} from "@test/periphery/PlainRelayedExit.sol";
import {VmCoolAccount} from "@test/periphery/RelayedWithdrawal.sol";

struct OutboxWitness {
  uint256 epoch;
  uint256 numCheckpointsInEpoch;
  uint256 leafIndex;
  bytes32[] path;
}

/// Builds the calldata, calls the target and measures the gas as aztec-relay's `RelayExecutor.executeBatch` does.
contract RelayExecutorCall {
  function execute(
    address _target,
    uint32 _selector,
    bytes calldata _args,
    uint256 _gasLimit,
    OutboxWitness calldata _w
  ) external returns (bool ok, uint256 gasUsed) {
    bytes memory data = bytes.concat(bytes4(_selector), _args);
    data = bytes.concat(data, witnessArgs(_args.length, _w));
    uint256 before = gasleft();
    assembly ("memory-safe") {
      ok := call(_gasLimit, _target, 0, add(data, 0x20), mload(data), 0, 0)
    }
    gasUsed = before - gasleft();
  }

  /// `RelayLib.witnessArgs`.
  function witnessArgs(uint256 _argsLength, OutboxWitness calldata _w) internal pure returns (bytes memory) {
    return
      abi.encodePacked(_w.epoch, _w.numCheckpointsInEpoch, _w.leafIndex, _argsLength + 4 * 32, _w.path.length, _w.path);
  }
}

contract RelayWithdrawalAdapterTest is PlainRelayedExit {
  uint256 internal constant GAS_LIMIT = 3_000_000;
  uint256 internal constant BUSY_CHECKPOINT_PATH_DEPTH = 12;
  uint256 internal constant STABLECOIN_USER_PAYLOAD_BYTES = 101;

  RelayWithdrawalAdapter internal adapter;
  RelayExecutorCall internal relayExecutor;
  MultiStepExecutor internal multiStepExecutor;
  address internal recipient = makeAddr("recipient");

  function setUp() public override {
    stablecoinWithdrawalFee = 0.1 ether;
    super.setUp();
    adapter = new RelayWithdrawalAdapter();
    relayExecutor = new RelayExecutorCall();
    multiStepExecutor = new MultiStepExecutor();
  }

  function test_GivenAPlainWithdrawal_ThenTheRecipientIsPaidAndNoRelayerIs() external givenTeeIsRegistered("tee") {
    uint256 gasUsed = _relayPlainWithdrawal(RELAYED_WITHDRAWAL_PATH_DEPTH);
    console2.log("plain withdrawal through the adapter, path depth 5: gas", gasUsed);

    assertEq(
      underlying.balanceOf(recipient), RELAYED_WITHDRAWAL_AMOUNT - RELAYED_WITHDRAWAL_PROVER_TIP - plainWithdrawalFee
    );
    assertEq(underlying.balanceOf(address(adapter)), 0);
    assertEq(underlying.balanceOf(address(relayExecutor)), 0);
    assertEq(underlying.balanceOf(address(0)), 0);
    assertEq(underlying.balanceOf(address(plainWithdrawalSubsidy)), 1_000_000 ether, "the subsidy paid a relayer");
  }

  function test_GivenAPlainWithdrawalFromABusyCheckpoint_ThenItFitsTheGasLimit() external givenTeeIsRegistered("tee") {
    uint256 gasUsed = _relayPlainWithdrawal(BUSY_CHECKPOINT_PATH_DEPTH);
    console2.log("plain withdrawal through the adapter, path depth 12: gas", gasUsed);
    assertLt(gasUsed, 250_000);
  }

  function test_GivenAStablecoinWithdrawal_ThenThe128ByteFunctionHoldsItsPayload()
    external
    givenTeeIsRegistered("tee")
  {
    bytes memory payload = abi.encodePacked(
      RELAY_ROUTE_DAI, recipient, uint128(0), uint128(0), bytes32(0), SafeCast.toUint128(0)
    );
    assertEq(payload.length, STABLECOIN_USER_PAYLOAD_BYTES);
    WithdrawParams memory p = _params(address(stablecoinWithdrawalExecutor), payload);

    (bool ok, uint256 gasUsed) =
      _relay(RelayWithdrawalAdapter.withdraw4.selector, p, payload, 4, RELAYED_WITHDRAWAL_PATH_DEPTH);
    console2.log("stablecoin withdrawal of DAI through the adapter, path depth 5: gas", gasUsed);

    assertTrue(ok);
    assertEq(
      underlying.balanceOf(recipient),
      RELAYED_WITHDRAWAL_AMOUNT - RELAYED_WITHDRAWAL_PROVER_TIP - stablecoinWithdrawalFee
    );
  }

  function test_GivenAMultiStepWithdrawal_ThenThe1024ByteFunctionHoldsItsPayload()
    external
    givenTeeIsRegistered("tee")
  {
    bytes memory payload = _multiStepPayload(0, 12);
    assertEq(payload.length, 32 * 32);
    WithdrawParams memory p = _params(address(multiStepExecutor), payload);

    (bool ok, uint256 gasUsed) =
      _relay(RelayWithdrawalAdapter.withdraw32.selector, p, payload, 32, RELAYED_WITHDRAWAL_PATH_DEPTH);
    console2.log("multi-step withdrawal of 12 transfers through withdraw32: gas", gasUsed);

    assertTrue(ok);
    assertEq(underlying.balanceOf(recipient), RELAYED_WITHDRAWAL_AMOUNT - RELAYED_WITHDRAWAL_PROVER_TIP - 12);
  }

  function test_GivenAMultiStepWithdrawal_ThenThe4096ByteFunctionHoldsItsPayload()
    external
    givenTeeIsRegistered("tee")
  {
    bytes memory payload = _multiStepPayload(0, 60);
    assertEq(payload.length, 128 * 32);
    WithdrawParams memory p = _params(address(multiStepExecutor), payload);

    (bool ok, uint256 gasUsed) = _relay(RelayWithdrawalAdapter.withdraw128.selector, p, payload, 128, 5);
    console2.log("multi-step withdrawal of 60 transfers through withdraw128: gas", gasUsed);

    assertTrue(ok);
    assertEq(underlying.balanceOf(recipient), RELAYED_WITHDRAWAL_AMOUNT - RELAYED_WITHDRAWAL_PROVER_TIP - 60);
  }

  function test_GivenAPayloadShorterThanTheFunctionHolds_ThenTheWordsPastItsLengthAreDropped()
    external
    givenTeeIsRegistered("tee")
  {
    bytes memory payload = abi.encode(recipient, uint256(0));
    WithdrawParams memory p = _params(address(plainWithdrawalExecutor), payload);

    (bool ok,) = _relay(RelayWithdrawalAdapter.withdraw32.selector, p, payload, 32, RELAYED_WITHDRAWAL_PATH_DEPTH);

    assertTrue(ok);
    assertGt(underlying.balanceOf(recipient), 0);
  }

  function test_GivenALengthAboveWhatTheFunctionHolds_ThenItReverts() external givenTeeIsRegistered("tee") {
    bytes memory payload = abi.encode(recipient, uint256(0));
    WithdrawParams memory p = _params(address(plainWithdrawalExecutor), payload);
    (bytes32[] memory path,) = _pathAndRoot(_messageHash(p), p.leafIndex, RELAYED_WITHDRAWAL_PATH_DEPTH);
    bytes32[4] memory words;

    RelayWithdrawalAdapter.Withdrawal memory withdrawal = _withdrawal(p, 4 * 32 + 1);

    vm.expectRevert(Errors.RelayWithdrawalAdapter__UserPayloadTooLong.selector);
    adapter.withdraw4(withdrawal, words, p.epochNumber, RELAYED_WITHDRAWAL_CHECKPOINTS, 0, path);
  }

  function test_GivenALengthThatIsNotThePayloads_ThenThePortalRejectsThePayload() external givenTeeIsRegistered("tee") {
    bytes memory payload = abi.encode(recipient, uint256(0));
    WithdrawParams memory p = _params(address(plainWithdrawalExecutor), payload);
    (bytes32[] memory path, bytes32 root) = _pathAndRoot(_messageHash(p), p.leafIndex, RELAYED_WITHDRAWAL_PATH_DEPTH);
    _insertRelayedWithdrawalRoot(root);
    bytes32[4] memory words = [bytes32(uint256(uint160(recipient))), 0, 0, 0];

    RelayWithdrawalAdapter.Withdrawal memory withdrawal = _withdrawal(p, 64);

    for (uint256 length = 63; length <= 65; length += 2) {
      withdrawal.userPayloadLength = length;
      vm.expectRevert(CoreErrors.OxidePortal__InvalidUserPayload.selector);
      adapter.withdraw4(withdrawal, words, p.epochNumber, RELAYED_WITHDRAWAL_CHECKPOINTS, 0, path);
    }
    withdrawal.userPayloadLength = 64;
    adapter.withdraw4(withdrawal, words, p.epochNumber, RELAYED_WITHDRAWAL_CHECKPOINTS, 0, path);
  }

  function test_GivenAPlainPayloadWithARelayerTip_ThenTheExecutorReverts() external givenTeeIsRegistered("tee") {
    bytes memory payload = abi.encode(recipient, RELAYED_WITHDRAWAL_TIP);
    _expectTipRevert(
      address(plainWithdrawalExecutor),
      payload,
      abi.encodeWithSelector(Errors.PlainWithdrawalExecutor__ZeroTipRecipient.selector)
    );
  }

  function test_GivenAStablecoinPayloadWithARelayerTip_ThenTheExecutorReverts() external givenTeeIsRegistered("tee") {
    bytes memory payload = abi.encodePacked(
      RELAY_ROUTE_DAI, recipient, uint128(0), uint128(0), bytes32(0), SafeCast.toUint128(RELAYED_WITHDRAWAL_TIP)
    );
    _expectTipRevert(
      address(stablecoinWithdrawalExecutor),
      payload,
      abi.encodeWithSelector(Errors.StablecoinWithdrawalExecutor__ZeroTipRecipient.selector)
    );
  }

  /// `MultiStepExecutor` does not check the tip recipient. This token refuses a transfer to the zero address; a token
  /// that allows one loses the tip.
  function test_GivenAMultiStepPayloadWithARelayerTip_ThenTheTipGoesToTheZeroAddress()
    external
    givenTeeIsRegistered("tee")
  {
    _expectTipRevert(
      address(multiStepExecutor),
      _multiStepPayload(RELAYED_WITHDRAWAL_TIP, 0),
      abi.encodeWithSelector(IERC20Errors.ERC20InvalidReceiver.selector, address(0))
    );
  }

  function _relayPlainWithdrawal(uint256 _depth) internal returns (uint256 gasUsed) {
    bytes memory payload = abi.encode(recipient, uint256(0));
    WithdrawParams memory p = _params(address(plainWithdrawalExecutor), payload);
    bool ok;
    (ok, gasUsed) = _relay(RelayWithdrawalAdapter.withdraw4.selector, p, payload, 4, _depth);
    assertTrue(ok, "the relayed withdrawal reverted");
  }

  function _expectTipRevert(address _executor, bytes memory _payload, bytes memory _revertData) internal {
    WithdrawParams memory p = _params(_executor, _payload);
    (bytes32[] memory path, bytes32 root) = _pathAndRoot(_messageHash(p), p.leafIndex, RELAYED_WITHDRAWAL_PATH_DEPTH);
    _insertRelayedWithdrawalRoot(root);
    bytes32[32] memory words;
    bytes memory padded = bytes.concat(_payload, new bytes(32 * 32 - _payload.length));
    for (uint256 i = 0; i < 32; i++) {
      words[i] = bytes32(_slice(padded, i * 32));
    }

    RelayWithdrawalAdapter.Withdrawal memory withdrawal = _withdrawal(p, _payload.length);

    vm.expectRevert(_revertData);
    adapter.withdraw32(withdrawal, words, p.epochNumber, RELAYED_WITHDRAWAL_CHECKPOINTS, p.leafIndex, path);
  }

  /// Runs the relay of one withdrawal as the `RelayExecutor` does: the static arguments that a request fixes, then
  /// the witness.
  function _relay(bytes4 _selector, WithdrawParams memory p, bytes memory _payload, uint256 _words, uint256 _depth)
    internal
    returns (bool ok, uint256 gasUsed)
  {
    (bytes32[] memory path, bytes32 root) = _pathAndRoot(_messageHash(p), p.leafIndex, _depth);
    _insertRelayedWithdrawalRoot(root);
    bytes memory args =
      bytes.concat(abi.encode(_withdrawal(p, _payload.length)), _payload, new bytes(_words * 32 - _payload.length));
    OutboxWitness memory witness = OutboxWitness({
      epoch: p.epochNumber, numCheckpointsInEpoch: RELAYED_WITHDRAWAL_CHECKPOINTS, leafIndex: p.leafIndex, path: path
    });

    _coolEveryAccountOfTheRelay(recipient);
    VmCoolAccount(address(vm)).cool(address(adapter));
    VmCoolAccount(address(vm)).cool(p.executor);
    return relayExecutor.execute(address(adapter), uint32(_selector), args, GAS_LIMIT, witness);
  }

  function _params(address _executor, bytes memory _payload) internal returns (WithdrawParams memory p) {
    p = _defaultWithdrawParams();
    p.executor = _executor;
    p.amount = RELAYED_WITHDRAWAL_AMOUNT;
    p.proverTip = RELAYED_WITHDRAWAL_PROVER_TIP;
    p.epochNumber = RELAYED_WITHDRAWAL_EPOCH;
    p.leafIndex = 0;
    p.withdrawalId = RELAYED_WITHDRAWAL_ID;
    p.userPayloadHash = Hash.sha256ToField(_payload);
    _setCheckpoint(p.epochNumber);
  }

  function _withdrawal(WithdrawParams memory p, uint256 _userPayloadLength)
    internal
    view
    returns (RelayWithdrawalAdapter.Withdrawal memory)
  {
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(teePk, _finalDigest(p));
    return RelayWithdrawalAdapter.Withdrawal({
      portal: IOxidePortal(address(portal)),
      content: _content(p),
      userPayloadLength: _userPayloadLength,
      checkpointNumber: p.checkpointNumber,
      withdrawalId: p.withdrawalId,
      teeSignatureR: r,
      teeSignatureS: s,
      teeSignatureV: v
    });
  }

  /// Pays one wei to each of `_transferCount` recipients and the rest to `recipient`.
  function _multiStepPayload(uint256 _relayerTip, uint256 _transferCount) internal view returns (bytes memory) {
    MultiStepExecutor.Transfer[] memory transfers = new MultiStepExecutor.Transfer[](_transferCount);
    for (uint256 i = 0; i < _transferCount; i++) {
      transfers[i] = MultiStepExecutor.Transfer({amount: 1, recipient: address(uint160(0xF00D + i))});
    }
    return abi.encode(
      MultiStepExecutor.UserPayload({
        relayerTip: _relayerTip,
        recoveryCommitment: bytes32(0),
        remainderRecipient: recipient,
        transfers: transfers,
        steps: new MultiStepExecutor.Step[](0)
      })
    );
  }

  function _slice(bytes memory _data, uint256 _offset) internal pure returns (bytes32 word) {
    assembly ("memory-safe") {
      word := mload(add(add(_data, 0x20), _offset))
    }
  }
}
