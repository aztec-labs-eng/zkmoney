// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {RecoveryAuthLib} from "@periphery/RecoveryAuthLib.sol";
import {RecoveryCommitmentLib} from "@periphery/RecoveryCommitmentLib.sol";
import {RecoveryEscrow} from "@periphery/RecoveryEscrow.sol";

// solhint-disable-next-line oxide/no-comments
/// @notice Recovers refunds from escrows, each at the address its recovery commitment derives. An escrow gets its code
/// at its first recovery.
contract RecoveryEscrowFactory {
  address public immutable IMPLEMENTATION = address(new RecoveryEscrow());

  function recover(
    bytes32 _recoverySalt,
    address _account,
    bytes calldata _signature,
    address _target,
    address _token,
    uint256 _deadline
  ) external {
    bytes32 commitment = RecoveryCommitmentLib.deriveRecoveryCommitment(_recoverySalt, _account);
    address escrow = escrowOf(commitment);
    bytes32 digest = keccak256(abi.encode(escrow, block.chainid, _target, _token, _deadline));
    RecoveryAuthLib.authorize(commitment, _recoverySalt, _account, digest, _signature, _deadline);

    if (escrow.code.length == 0) {
      Clones.cloneDeterministic(IMPLEMENTATION, commitment);
    }
    RecoveryEscrow(payable(escrow)).recover(_token, _target);
  }

  function escrowOf(bytes32 _recoveryCommitment) public view returns (address) {
    return Clones.predictDeterministicAddress(IMPLEMENTATION, _recoveryCommitment);
  }
}
