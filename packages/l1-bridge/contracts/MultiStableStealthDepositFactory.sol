// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

import {MultiStableStealthDeposit} from "./MultiStableStealthDeposit.sol";

/**
 * @title MultiStableStealthDepositFactory
 * @notice CREATE2 factory for `MultiStableStealthDeposit`, deployed as EIP-1167
 *         minimal proxies (clones) of a single shared implementation. The
 *         implementation is deployed once in this factory's constructor; every
 *         stealth deposit is then a ~45-byte clone, so per-deposit deploy cost
 *         is a small fixed amount regardless of the implementation's size.
 *
 *         Salt = keccak256(recipientHash || refundAddress), derived on-chain
 *         from the deploy arguments. This is load-bearing for security: a
 *         clone's CREATE2 address depends only on (factory, implementation,
 *         salt), NOT on the init args, so the salt MUST be bound to
 *         (recipientHash, refundAddress). Deriving it here (rather than
 *         accepting a caller-supplied salt) guarantees the pre-funded stealth
 *         address can only ever be initialized with the exact recipient/refund
 *         pair it was computed from — an attacker cannot deploy a clone at a
 *         victim's address and redirect the funds.
 */
contract MultiStableStealthDepositFactory {
  /// @notice The shared implementation every deposit clones.
  address public immutable implementation;

  /// @notice Emitted when a stealth deposit is deployed and swept.
  event MultiStableStealthDepositDeployed(
    address indexed depositAddress, bytes32 indexed recipientHash, address refundAddress
  );

  constructor() {
    implementation = address(new MultiStableStealthDeposit());
  }

  /// @notice Deploy a `MultiStableStealthDeposit` clone via CREATE2 and run its
  ///         swap-and-deposit `initialize` in the same transaction.
  function deploy(bytes32 recipientHash, address refundAddress) external returns (address addr) {
    bytes32 salt = _salt(recipientHash, refundAddress);
    addr = Clones.cloneDeterministic(implementation, salt);
    MultiStableStealthDeposit(addr).initialize(recipientHash, refundAddress);
    emit MultiStableStealthDepositDeployed(addr, recipientHash, refundAddress);
  }

  /// @notice Compute the deterministic CREATE2 address for a deployment.
  function computeAddress(bytes32 recipientHash, address refundAddress) external view returns (address) {
    return Clones.predictDeterministicAddress(implementation, _salt(recipientHash, refundAddress), address(this));
  }

  /// @notice Compute the salt from deposit parameters.
  function computeSalt(bytes32 recipientHash, address refundAddress) external pure returns (bytes32) {
    return _salt(recipientHash, refundAddress);
  }

  function _salt(bytes32 recipientHash, address refundAddress) internal pure returns (bytes32) {
    return keccak256(abi.encodePacked(recipientHash, refundAddress));
  }
}
