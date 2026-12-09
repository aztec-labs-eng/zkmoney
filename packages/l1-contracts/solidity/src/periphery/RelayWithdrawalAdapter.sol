// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {Errors} from "@periphery/Errors.sol";

// solhint-disable-next-line oxide/no-comments
/**
 * @notice Lets aztec-relay's `RelayExecutor` finalize a withdrawal on any `OxidePortal`.
 *
 * The executor calls a target with the arguments that the relay request fixes, followed by the Outbox witness of the
 * request's precondition message: `(uint256 epoch, uint256 numCheckpointsInEpoch, uint256 leafIndex, bytes32[] path)`.
 * The arguments before the witness must be static, and `IOxidePortal.WithdrawArgs` is not: it holds the witness in the
 * middle, next to three `bytes`. Each `withdraw<N>` takes those `bytes` as static words and passes the portal the
 * `WithdrawArgs` they make. The precondition message is the withdrawal's own L2-to-L1 message, which the portal
 * consumes.
 *
 * - The user payload travels as `N` words, of which the first `userPayloadLength` bytes count. Use the smallest
 *   function that holds the payload: 128 bytes cover the plain, stablecoin and migration executors, and the larger
 *   two cover the ABI-encoded payload of `MultiStepExecutor`.
 * - The TEE signature travels as `(r, s, v)`, the 65 bytes that the portal recovers the signer from.
 * - The relayer payload is always 20 zero bytes, which every executor reads as "no tip recipient". The relay vault
 *   pays the relayer, so the user payload must set a relayer tip of zero. With a tip above zero the plain, stablecoin
 *   and migration executors revert, and `MultiStepExecutor` sends the tip to the zero address, if the token lets it.
 *
 * The adapter holds no funds, has no owner and no state. Anyone can call it, as anyone can call the portal.
 */
contract RelayWithdrawalAdapter {
  // solhint-disable-next-line oxide/no-comments
  /// @notice The arguments of `IOxidePortal.withdraw` that a relay request fixes, less the user payload words.
  struct Withdrawal {
    IOxidePortal portal;
    IOxidePortal.WithdrawContent content;
    uint256 userPayloadLength;
    uint256 checkpointNumber;
    bytes32 withdrawalId;
    bytes32 teeSignatureR;
    bytes32 teeSignatureS;
    uint8 teeSignatureV;
  }

  uint256 internal constant RELAYER_PAYLOAD_BYTES = 20;

  function withdraw4(
    Withdrawal calldata _withdrawal,
    bytes32[4] calldata _userPayload,
    uint256 _epoch,
    uint256 _numCheckpointsInEpoch,
    uint256 _leafIndex,
    bytes32[] calldata _path
  ) external {
    uint256 offset;
    assembly {
      offset := _userPayload
    }
    _withdraw(_args(_withdrawal, offset, 4 * 32), _withdrawal.portal, _epoch, _numCheckpointsInEpoch, _leafIndex, _path);
  }

  function withdraw32(
    Withdrawal calldata _withdrawal,
    bytes32[32] calldata _userPayload,
    uint256 _epoch,
    uint256 _numCheckpointsInEpoch,
    uint256 _leafIndex,
    bytes32[] calldata _path
  ) external {
    uint256 offset;
    assembly {
      offset := _userPayload
    }
    _withdraw(
      _args(_withdrawal, offset, 32 * 32), _withdrawal.portal, _epoch, _numCheckpointsInEpoch, _leafIndex, _path
    );
  }

  function withdraw128(
    Withdrawal calldata _withdrawal,
    bytes32[128] calldata _userPayload,
    uint256 _epoch,
    uint256 _numCheckpointsInEpoch,
    uint256 _leafIndex,
    bytes32[] calldata _path
  ) external {
    uint256 offset;
    assembly {
      offset := _userPayload
    }
    _withdraw(
      _args(_withdrawal, offset, 128 * 32), _withdrawal.portal, _epoch, _numCheckpointsInEpoch, _leafIndex, _path
    );
  }

  function _withdraw(
    IOxidePortal.WithdrawArgs memory _withdrawArgs,
    IOxidePortal _portal,
    uint256 _epoch,
    uint256 _numCheckpointsInEpoch,
    uint256 _leafIndex,
    bytes32[] calldata _path
  ) private {
    _withdrawArgs.epochNumber = _epoch;
    _withdrawArgs.numCheckpointsInEpoch = _numCheckpointsInEpoch;
    _withdrawArgs.leafIndex = _leafIndex;
    _withdrawArgs.path = _path;
    _portal.withdraw(_withdrawArgs);
  }

  // solhint-disable-next-line oxide/no-comments
  /// @dev The portal's arguments less the witness. The user payload is `_userPayloadCapacity` bytes of calldata at
  /// `_userPayloadOffset`, cut to `userPayloadLength`.
  function _args(Withdrawal calldata _withdrawal, uint256 _userPayloadOffset, uint256 _userPayloadCapacity)
    private
    pure
    returns (IOxidePortal.WithdrawArgs memory withdrawArgs)
  {
    uint256 length = _withdrawal.userPayloadLength;
    require(length <= _userPayloadCapacity, Errors.RelayWithdrawalAdapter__UserPayloadTooLong());
    bytes calldata userPayload;
    assembly {
      userPayload.offset := _userPayloadOffset
      userPayload.length := length
    }

    withdrawArgs.content = _withdrawal.content;
    withdrawArgs.userPayload = userPayload;
    withdrawArgs.relayerPayload = new bytes(RELAYER_PAYLOAD_BYTES);
    withdrawArgs.checkpointNumber = _withdrawal.checkpointNumber;
    withdrawArgs.withdrawalId = _withdrawal.withdrawalId;
    withdrawArgs.teeSignature =
      abi.encodePacked(_withdrawal.teeSignatureR, _withdrawal.teeSignatureS, _withdrawal.teeSignatureV);
  }
}
