// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @title IObsidionTokenPortal
 * @notice Interface for the Obsidion Token Portal
 *
 *         Phase C of the oxide-interop refactor pins the surface to match
 *         oxide's `TEEPortal` selectors and event topics. Two trailing
 *         arguments — `_predicateAuth` on deposit and `_teeSignature` on
 *         withdraw — are plumbed for the §5 / §8.4 follow-up seams and
 *         ignored today.
 */
interface IObsidionTokenPortal {
    /**
     * @notice Deposit tokens to Aztec using recipient hash authorization
     * @dev Selector matches oxide `deposit(bytes32,uint256,bytes)` = 0x1acc8486.
     * @param recipientHash Hash of (DOMAIN || chainId || portal || stealth_tag)
     * @param amount Amount of tokens to deposit
     * @param _predicateAuth Reserved for IPredicate.verify() — pass empty bytes today.
     * @return key The message key
     * @return index The message leaf index
     */
    function deposit(bytes32 recipientHash, uint256 amount, bytes calldata _predicateAuth)
        external
        returns (bytes32 key, uint256 index);

    /**
     * @notice Withdraw tokens from the portal to an L1 recipient
     * @dev Trailing `_teeSignature` is the §8.4 TEE-attestation seam — pass
     *      empty bytes today. Selector after Phase C is 0x016cb283.
     * @param recipient The L1 recipient address
     * @param amount The amount to withdraw
     * @param checkpointNumber The checkpoint number containing the message
     * @param leafIndex The leaf index of the message
     * @param path The merkle proof path
     * @param _teeSignature Reserved for TEE attestation — pass empty bytes today.
     */
    function withdraw(
        address recipient,
        uint256 amount,
        uint256 checkpointNumber,
        uint256 leafIndex,
        bytes32[] calldata path,
        bytes calldata _teeSignature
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
