// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @title IObsidionTokenPortal
 * @notice Interface for the Obsidion Token Portal
 */
interface IObsidionTokenPortal {
    /**
     * @notice Deposit tokens to Aztec using recipient hash authorization
     * @param recipientHash Hash of (DOMAIN || chainId || portal || recipient || derivationIndex)
     * @param amount Amount of tokens to deposit
     * @return key The message key
     * @return index The message leaf index
     */
    function depositToAztec(bytes32 recipientHash, uint256 amount) external returns (bytes32 key, uint256 index);

    /**
     * @notice Withdraw tokens from the portal to an L1 recipient
     * @dev Consumes an L2->L1 outbox message emitted by the L2 bridge.
     * @param recipient The L1 recipient address
     * @param amount The amount to withdraw
     * @param withCaller Whether to bind msg.sender as the expected L1 caller (otherwise caller=address(0))
     * @param checkpointNumber The checkpoint number containing the message
     * @param leafIndex The leaf index of the message
     * @param path The merkle proof path
     */
    function withdraw(
        address recipient,
        uint256 amount,
        bool withCaller,
        uint256 checkpointNumber,
        uint256 leafIndex,
        bytes32[] calldata path
    ) external;

    /**
     * @notice Get the underlying ERC20 token
     * @return The ERC20 token contract
     */
    function underlying() external view returns (IERC20);

    /**
     * @notice Get the L2 bridge contract address
     * @return The L2 bridge address as bytes32
     */
    function l2Bridge() external view returns (bytes32);
}
