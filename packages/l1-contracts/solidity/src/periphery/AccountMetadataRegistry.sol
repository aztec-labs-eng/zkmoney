// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {INameRegistry} from "./interfaces/INameRegistry.sol";
import {Errors} from "@periphery/Errors.sol";

contract AccountMetadataRegistry {
  event UserRecordUpdated(address indexed user, UserRecord record);
  event ResolverOperatorUpdated(address indexed resolverOperator, ResolverOperator entry, bytes publicKey);
  event ResolverSharedSecretSealed(address indexed user, address indexed resolverOperator, bytes handover);

  uint256 public constant HANDOVER_BYTES = 1714;
  uint256 public constant PUBLIC_KEY_BYTES = 1665;

  struct UserRecord {
    bytes32 l2Address;
    uint256 rollupVersion;
    bytes32 sharedSecretCommitment;
    address resolverOperator;
  }

  struct ResolverOperator {
    bytes32 publicKeyHash;
    bytes32 l2Address;
    string url;
    address oxidePortal;
  }

  INameRegistry public immutable NAME_REGISTRY;

  mapping(address => UserRecord) public userRecords;
  mapping(address => ResolverOperator) public resolverOperators;

  constructor(INameRegistry nameRegistry) {
    require(address(nameRegistry) != address(0), Errors.AccountMetadataRegistry__ZeroNameRegistry());
    NAME_REGISTRY = nameRegistry;
  }

  function setUserRecord(address user, UserRecord calldata record, bytes calldata handover) external {
    _checkMsgSenderAuthorizedToUpdate(user);
    bool sealsSharedSecret =
      _checkHandover(userRecords[user], record.resolverOperator, record.sharedSecretCommitment, handover);
    userRecords[user] = record;
    emit UserRecordUpdated(user, record);
    if (sealsSharedSecret) emit ResolverSharedSecretSealed(user, record.resolverOperator, handover);
  }

  function updateL2Address(address user, bytes32 l2Address, uint256 rollupVersion) external {
    _checkMsgSenderAuthorizedToUpdate(user);
    UserRecord storage record = _getUserRecordStorage(user);
    record.l2Address = l2Address;
    record.rollupVersion = rollupVersion;
    emit UserRecordUpdated(user, record);
  }

  function updateResolution(
    address user,
    address resolverOperator,
    bytes32 sharedSecretCommitment,
    bytes calldata handover
  ) external {
    _checkMsgSenderAuthorizedToUpdate(user);
    UserRecord storage record = _getUserRecordStorage(user);
    bool sealsSharedSecret = _checkHandover(record, resolverOperator, sharedSecretCommitment, handover);
    record.sharedSecretCommitment = sharedSecretCommitment;
    record.resolverOperator = resolverOperator;
    emit UserRecordUpdated(user, record);
    if (sealsSharedSecret) emit ResolverSharedSecretSealed(user, resolverOperator, handover);
  }

  function getUserRecord(address user) external view returns (UserRecord memory) {
    return _getUserRecordStorage(user);
  }

  function hasUserRecord(address user) external view returns (bool) {
    return userRecords[user].sharedSecretCommitment != bytes32(0);
  }

  function _checkMsgSenderAuthorizedToUpdate(address user) internal view {
    require(
      msg.sender == user || msg.sender == NAME_REGISTRY.registrationController(),
      Errors.AccountMetadataRegistry__Unauthorized(msg.sender, user)
    );
  }

  function _getUserRecordStorage(address user) internal view returns (UserRecord storage record) {
    record = userRecords[user];
    require(record.sharedSecretCommitment != bytes32(0), Errors.AccountMetadataRegistry__UserRecordNotFound(user));
  }

  // solhint-disable-next-line oxide/no-comments
  /// @dev A new commitment or operator needs a handover. Any write may carry one, to re-seal the same shared secret.
  function _checkHandover(
    UserRecord storage current,
    address resolverOperator,
    bytes32 sharedSecretCommitment,
    bytes calldata handover
  ) internal view returns (bool sealsSharedSecret) {
    require(sharedSecretCommitment != bytes32(0), Errors.AccountMetadataRegistry__ZeroSharedSecretCommitment());
    sealsSharedSecret = handover.length != 0 || current.sharedSecretCommitment != sharedSecretCommitment
      || current.resolverOperator != resolverOperator;
    require(
      !sealsSharedSecret || handover.length == HANDOVER_BYTES,
      Errors.AccountMetadataRegistry__InvalidHandoverLength(HANDOVER_BYTES, handover.length)
    );
  }

  function setResolverOperator(ResolverOperator calldata entry, bytes calldata publicKey) external {
    if (bytes(entry.url).length == 0) revert Errors.AccountMetadataRegistry__EmptyResolverOperatorURL();
    if (entry.oxidePortal == address(0)) revert Errors.AccountMetadataRegistry__EmptyOxidePortal();
    if (entry.l2Address == bytes32(0)) revert Errors.AccountMetadataRegistry__EmptyResolverOperatorL2Address();
    if (publicKey.length != PUBLIC_KEY_BYTES) {
      revert Errors.AccountMetadataRegistry__InvalidPublicKeyLength(PUBLIC_KEY_BYTES, publicKey.length);
    }
    bytes32 keyHash = sha256(publicKey);
    if (entry.publicKeyHash != keyHash) {
      revert Errors.AccountMetadataRegistry__PublicKeyHashMismatch(keyHash, entry.publicKeyHash);
    }

    resolverOperators[msg.sender] = entry;
    emit ResolverOperatorUpdated(msg.sender, entry, publicKey);
  }

  function getResolverOperator(address resolverOperator) external view returns (ResolverOperator memory) {
    ResolverOperator memory entry = resolverOperators[resolverOperator];
    if (bytes(entry.url).length == 0) {
      revert Errors.AccountMetadataRegistry__ResolverOperatorNotFound(resolverOperator);
    }
    return entry;
  }
}
