// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {StealthDeposit} from "./StealthDeposit.sol";

/**
 * @title StealthDepositFactory
 * @notice CREATE2 factory for `StealthDeposit`. Per-resolution uniqueness is
 *         supplied entirely by the constructor args — `recipientHash` (which
 *         embeds the gateway's per-resolution salt) and `recoveryAddress`
 *         (per-resolution scalar-mul of the user's base recovery key). The
 *         salt is therefore just a `keccak256` of those args.
 */
contract StealthDepositFactory {
    event StealthDepositDeployed(
        address indexed depositAddress,
        bytes32 indexed recipientHash,
        address recoveryAddress,
        address token,
        address portal
    );

    /**
     * @notice Deploy a StealthDeposit contract via CREATE2
     * @param salt The deterministic salt (keccak256 of deposit parameters)
     * @param recipientHash The recipient hash for the L2 claim
     * @param refundAddress Address that can recover stuck tokens
     * @param token The ERC20 token being deposited
     * @param portal The oxide TEEPortal address
     * @return addr The deployed contract address
     */
    function deploy(
        bytes32 salt,
        bytes32 recipientHash,
        address recoveryAddress,
        address token,
        address portal
    ) external returns (address addr) {
        addr = address(
            new StealthDeposit{salt: salt}(recipientHash, recoveryAddress, token, portal)
        );

        emit StealthDepositDeployed(addr, recipientHash, recoveryAddress, token, portal);
    }

    /**
     * @notice Compute the CREATE2 address for a StealthDeposit deployment
     * @param salt The deterministic salt
     * @param recipientHash The recipient hash for the L2 claim
     * @param refundAddress Address that can recover stuck tokens
     * @param token The ERC20 token
     * @param portal The oxide TEEPortal address
     * @return The predicted deployment address
     */
    function computeAddress(
        bytes32 salt,
        bytes32 recipientHash,
        address recoveryAddress,
        address token,
        address portal
    ) external view returns (address) {
        bytes32 bytecodeHash = keccak256(
            abi.encodePacked(
                type(StealthDeposit).creationCode,
                abi.encode(recipientHash, recoveryAddress, token, portal)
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

    function computeSalt(bytes32 recipientHash, address recoveryAddress, address token)
        external
        pure
        returns (bytes32)
    {
        return keccak256(abi.encodePacked(recipientHash, recoveryAddress, token));
    }
}
