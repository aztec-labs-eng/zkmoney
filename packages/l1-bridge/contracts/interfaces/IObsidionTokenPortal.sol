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
     * @param recipientHash Hash of (DOMAIN || chainId || portal || recipient || salt || nonce)
     * @param amount Amount of tokens to deposit
     * @param nonce Per-deposit nonce (must equal the nonce inside recipientHash)
     * @return key The message key
     * @return index The message leaf index
     */
    function depositToAztec(bytes32 recipientHash, uint256 amount, uint64 nonce)
        external
        returns (bytes32 key, uint256 index);

    /**
     * @notice Withdraw tokens from the portal to an L1 recipient
     * @param recipient The L1 recipient address
     * @param amount The amount to withdraw
     * @param withCaller Whether to bind msg.sender as the expected L1 caller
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
     * @notice Pause the portal if the registry's canonical rollup no longer matches the cached one
     * @dev Callable by anyone. Reverts if registry is in sync or adminOverride is active.
     */
    function pause() external;

    /**
     * @notice Unpause the portal WITHOUT updating rollup addresses (governance capture defense)
     * @dev Only callable by admin. Sets adminOverride = true to prevent re-pause.
     */
    function unpause() external;

    /**
     * @notice Unpause the portal and atomically reconfigure for the current canonical rollup
     * @dev Only callable by admin. Clears adminOverride.
     * @param _newL2Bridge The L2 bridge contract address on the new rollup
     */
    function unpauseAndConfigureNewRollupAddresses(bytes32 _newL2Bridge) external;

    /**
     * @notice Transfer admin to a new address
     * @param _newAdmin The new admin address
     */
    function transferAdmin(address _newAdmin) external;

    /**
     * @notice Get the underlying ERC20 token
     */
    function underlying() external view returns (IERC20);

    /**
     * @notice Get the L2 bridge contract address
     */
    function l2Bridge() external view returns (bytes32);

    /**
     * @notice Whether the portal is currently paused
     */
    function paused() external view returns (bool);

    /**
     * @notice Whether admin override is active (ignoring registry mismatches)
     */
    function adminOverride() external view returns (bool);

    /**
     * @notice The current admin address
     */
    function admin() external view returns (address);
}
