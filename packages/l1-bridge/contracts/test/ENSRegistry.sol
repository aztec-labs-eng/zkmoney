// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

/**
 * @title ENSRegistry
 * @notice Minimal ENS Registry for local testing.
 *
 *         Implements the subset of ENS Registry needed to register names,
 *         assign resolvers, and look up owners/resolvers. Used by the
 *         local-ens-setup script to stand up ENS infrastructure on anvil.
 */
contract ENSRegistry {
  struct Record {
    address owner;
    address resolver;
    uint64 ttl;
  }

  mapping(bytes32 => Record) private records;

  event NewOwner(bytes32 indexed node, bytes32 indexed label, address owner);
  event Transfer(bytes32 indexed node, address owner);
  event NewResolver(bytes32 indexed node, address resolver);
  event NewTTL(bytes32 indexed node, uint64 ttl);

  modifier authorised(bytes32 node) {
    require(records[node].owner == msg.sender, "not authorised");
    _;
  }

  constructor() {
    records[0x00].owner = msg.sender;
    emit Transfer(0x00, msg.sender);
  }

  function setSubnodeOwner(bytes32 node, bytes32 label, address _owner) external authorised(node) returns (bytes32) {
    bytes32 subnode = keccak256(abi.encodePacked(node, label));
    records[subnode].owner = _owner;
    emit NewOwner(node, label, _owner);
    return subnode;
  }

  function setResolver(bytes32 node, address _resolver) external authorised(node) {
    records[node].resolver = _resolver;
    emit NewResolver(node, _resolver);
  }

  function setOwner(bytes32 node, address _owner) external authorised(node) {
    records[node].owner = _owner;
    emit Transfer(node, _owner);
  }

  function setTTL(bytes32 node, uint64 _ttl) external authorised(node) {
    records[node].ttl = _ttl;
    emit NewTTL(node, _ttl);
  }

  function owner(bytes32 node) external view returns (address) {
    return records[node].owner;
  }

  function resolver(bytes32 node) external view returns (address) {
    return records[node].resolver;
  }

  function ttl(bytes32 node) external view returns (uint64) {
    return records[node].ttl;
  }
}
