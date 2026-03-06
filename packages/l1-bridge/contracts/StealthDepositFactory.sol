// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {StealthDeposit} from "./StealthDeposit.sol";

/**
 * @title StealthDepositFactory
 * @notice Factory for deploying StealthDeposit contracts via CREATE2.
 *
 *         The salt is deterministic from the deposit parameters, ensuring
 *         each unique (recipientHash, refundAddress, token) combination
 *         maps to a unique deposit address.
 *
 *         Usage:
 *         1. Call computeAddress() off-chain to get the deposit address.
 *         2. User sends tokens to that address.
 *         3. Call deploy() to deploy the StealthDeposit contract — constructor
 *            atomically sweeps tokens to the portal.
 */
contract StealthDepositFactory {
    /// @notice Emitted when a stealth deposit is deployed and swept
    event StealthDepositDeployed(
        address indexed depositAddress,
        bytes32 indexed recipientHash,
        address refundAddress,
        address token,
        address portal
    );

    /**
     * @notice Deploy a StealthDeposit contract via CREATE2
     * @param salt The deterministic salt (keccak256 of deposit parameters)
     * @param recipientHash The recipient hash for the L2 claim
     * @param refundAddress Address that can recover stuck tokens
     * @param token The ERC20 token being deposited
     * @param portal The ObsidionTokenPortal address
     * @return addr The deployed contract address
     */
    function deploy(
        bytes32 salt,
        bytes32 recipientHash,
        address refundAddress,
        address token,
        address portal
    ) external returns (address addr) {
        addr = address(
            new StealthDeposit{salt: salt}(recipientHash, refundAddress, token, portal)
        );

        emit StealthDepositDeployed(addr, recipientHash, refundAddress, token, portal);
    }

    /**
     * @notice Compute the CREATE2 address for a StealthDeposit deployment
     * @param salt The deterministic salt
     * @param recipientHash The recipient hash for the L2 claim
     * @param refundAddress Address that can recover stuck tokens
     * @param token The ERC20 token
     * @param portal The ObsidionTokenPortal address
     * @return The predicted deployment address
     */
    function computeAddress(
        bytes32 salt,
        bytes32 recipientHash,
        address refundAddress,
        address token,
        address portal
    ) external view returns (address) {
        bytes32 bytecodeHash = keccak256(
            abi.encodePacked(
                type(StealthDeposit).creationCode,
                abi.encode(recipientHash, refundAddress, token, portal)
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
     * @param recipientHash The recipient hash
     * @param refundAddress The refund address
     * @param token The token address
     * @return The salt
     */
    function computeSalt(
        bytes32 recipientHash,
        address refundAddress,
        address token
    ) external pure returns (bytes32) {
        return keccak256(abi.encodePacked(recipientHash, refundAddress, token));
    }
}
