// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {StealthDeposit} from "./StealthDeposit.sol";

/**
 * @title StealthDepositFactory
 * @notice Factory for deploying StealthDeposit contracts via CREATE2.
 *
 *         The salt is deterministic from the deposit parameters, ensuring
 *         each unique (recipientHash, recoveryAddress, token, nonce) combination
 *         maps to a unique deposit address.
 */
contract StealthDepositFactory {
    /// @notice Emitted when a stealth deposit is deployed and swept
    event StealthDepositDeployed(
        address indexed depositAddress,
        bytes32 indexed recipientHash,
        address recoveryAddress,
        address token,
        address portal,
        uint64 nonce
    );

    /**
     * @notice Deploy a StealthDeposit contract via CREATE2
     */
    function deploy(
        bytes32 salt,
        bytes32 recipientHash,
        address recoveryAddress,
        address token,
        address portal,
        uint64 nonce
    ) external returns (address addr) {
        addr = address(
            new StealthDeposit{salt: salt}(recipientHash, recoveryAddress, token, portal, nonce)
        );

        emit StealthDepositDeployed(addr, recipientHash, recoveryAddress, token, portal, nonce);
    }

    /**
     * @notice Compute the CREATE2 address for a StealthDeposit deployment
     */
    function computeAddress(
        bytes32 salt,
        bytes32 recipientHash,
        address recoveryAddress,
        address token,
        address portal,
        uint64 nonce
    ) external view returns (address) {
        bytes32 bytecodeHash = keccak256(
            abi.encodePacked(
                type(StealthDeposit).creationCode,
                abi.encode(recipientHash, recoveryAddress, token, portal, nonce)
            )
        );

        return address(
            uint160(
                uint256(
                    keccak256(
                        abi.encodePacked(bytes1(0xff), address(this), salt, bytecodeHash)
                    )
                )
            )
        );
    }

    /**
     * @notice Compute the deterministic salt from deposit parameters
     */
    function computeSalt(
        bytes32 recipientHash,
        address recoveryAddress,
        address token,
        uint64 nonce
    ) external pure returns (bytes32) {
        return keccak256(abi.encodePacked(recipientHash, recoveryAddress, token, nonce));
    }
}
