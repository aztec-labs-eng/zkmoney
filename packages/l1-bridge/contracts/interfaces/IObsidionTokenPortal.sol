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
