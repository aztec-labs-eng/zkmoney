// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {MultiStableStealthDeposit} from "./MultiStableStealthDeposit.sol";

/**
 * @title MultiStableStealthDepositFactory
 * @notice CREATE2 factory for `MultiStableStealthDeposit`. All routing
 *         parameters live in the deposit contract's bytecode as compile-time
 *         constants, so the factory only needs the recipient hash and refund
 *         address to deploy.
 *
 *         Salt = keccak256(recipientHash || refundAddress). One stealth
 *         address per (recipient, refund) pair; the same address accepts USDC,
 *         USDT, or BOLD.
 */
contract MultiStableStealthDepositFactory {
  /// @notice Emitted when a stealth deposit is deployed and swept.
  event MultiStableStealthDepositDeployed(
    address indexed depositAddress, bytes32 indexed recipientHash, address refundAddress
  );

  /// @notice Deploy a `MultiStableStealthDeposit` via CREATE2.
  function deploy(bytes32 salt, bytes32 recipientHash, address refundAddress) external returns (address addr) {
    addr = address(new MultiStableStealthDeposit{salt: salt}(recipientHash, refundAddress));
    emit MultiStableStealthDepositDeployed(addr, recipientHash, refundAddress);
  }

  /// @notice Compute the deterministic CREATE2 address for a deployment.
  function computeAddress(bytes32 salt, bytes32 recipientHash, address refundAddress)
    external
    view
    returns (address)
  {
    bytes32 bytecodeHash = keccak256(
      abi.encodePacked(type(MultiStableStealthDeposit).creationCode, abi.encode(recipientHash, refundAddress))
    );

    return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, bytecodeHash)))));
  }

  /// @notice Compute the salt from deposit parameters.
  function computeSalt(bytes32 recipientHash, address refundAddress) external pure returns (bytes32) {
    return keccak256(abi.encodePacked(recipientHash, refundAddress));
  }
}
