// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IForwardingTable} from "./interfaces/IForwardingTable.sol";
import {ISIPA} from "./interfaces/ISIPA.sol";
import {ISIPAFactory} from "./interfaces/ISIPAFactory.sol";
import {SIPABase} from "./SIPABase.sol";
import {RecoveryCommitmentLib} from "./RecoveryCommitmentLib.sol";
import {Errors} from "@periphery/Errors.sol";

abstract contract SIPAFactoryBase is ISIPAFactory {
  uint256 private constant CLONE_IMPLEMENTATION_OFFSET = 10;
  uint256 private constant CLONE_RUNTIME_PREFIX = 45;
  uint256 private constant ARGS_LENGTH = 3 * 32;

  address public immutable IMPLEMENTATION;
  IForwardingTable public immutable FORWARDING_TABLE;

  constructor(address implementation) {
    IMPLEMENTATION = implementation;
    FORWARDING_TABLE = SIPABase(implementation).FORWARDING_TABLE();
    require(address(FORWARDING_TABLE) != address(0), Errors.SIPAFactoryBase__ZeroForwardingTable());
  }

  function isSIPA(address caller) external view returns (bool) {
    uint256 codeLength = caller.code.length;
    if (codeLength < CLONE_RUNTIME_PREFIX || codeLength > 24_576) return false;
    if (cloneImplementation(caller) != IMPLEMENTATION) return false;

    bytes memory args = Clones.fetchCloneArgs(caller);
    if (args.length != ARGS_LENGTH) return false;

    return
      caller == Clones.predictDeterministicAddressWithImmutableArgs(IMPLEMENTATION, args, bytes32(0), address(this));
  }

  function cloneImplementation(address clone) public view returns (address implementation) {
    bytes memory word = new bytes(20);
    assembly ("memory-safe") {
      extcodecopy(clone, add(word, 0x20), CLONE_IMPLEMENTATION_OFFSET, 20)
    }
    return address(bytes20(word));
  }

  function predictSIPA(bytes32 intentHash, bytes32 recoveryCommitment, bool resweepable)
    external
    view
    returns (address)
  {
    return Clones.predictDeterministicAddressWithImmutableArgs(
      IMPLEMENTATION, _args(intentHash, recoveryCommitment, resweepable), bytes32(0)
    );
  }

  function deploySIPA(bytes32 intentHash, bytes32 recoveryCommitment, bool resweepable) external returns (address) {
    return Clones.cloneDeterministicWithImmutableArgs(
      IMPLEMENTATION, _args(intentHash, recoveryCommitment, resweepable), bytes32(0)
    );
  }

  // solhint-disable-next-line oxide/no-comments
  /// @notice Sweeps `token` from the SIPA of `intentData`, and deploys the SIPA first when it has no code.
  function deployAndSweep(
    bytes32 recoveryCommitment,
    bool resweepable,
    address token,
    address relayer,
    bytes calldata intentData,
    bytes calldata proofs
  ) external returns (address sipa) {
    bytes memory args = _args(keccak256(intentData), recoveryCommitment, resweepable);
    sipa = Clones.predictDeterministicAddressWithImmutableArgs(IMPLEMENTATION, args, bytes32(0));
    if (sipa.code.length == 0) {
      Clones.cloneDeterministicWithImmutableArgs(IMPLEMENTATION, args, bytes32(0));
    }
    ISIPA(sipa).sweep(token, relayer, intentData, proofs);
  }

  function _args(bytes32 intentHash, bytes32 recoveryCommitment, bool resweepable) private pure returns (bytes memory) {
    require(
      RecoveryCommitmentLib.fitsL2Field(recoveryCommitment),
      Errors.SIPAFactoryBase__RecoveryCommitmentTooLarge(recoveryCommitment)
    );
    return abi.encode(
      SIPABase.Args({intentHash: intentHash, recoveryCommitment: recoveryCommitment, resweepable: resweepable})
    );
  }
}
