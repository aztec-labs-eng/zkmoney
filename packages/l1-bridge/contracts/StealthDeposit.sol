// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IObsidionTokenPortal} from "./interfaces/IObsidionTokenPortal.sol";


/**
 * @title StealthDeposit
 * @notice Deployed via CREATE2 at a deterministic address. Constructor auto-sweeps
 *         any ERC20 balance to the ObsidionTokenPortal, bridging it to Aztec L2.
 *
 *         The per-deposit `nonce` is baked into the constructor args so that the
 *         portal sees a unique (recipientHash, amount, nonce) tuple per deposit.
 *
 *         Privacy: Each deposit uses a unique recipientHash derived from ECDH stealth
 *         keys, making deposits unlinkable even to the same L2 recipient.
 *
 *         Recovery: If tokens get stuck (e.g. wrong token sent), the recoveryAddress
 *         can call recover() to retrieve them.
 */
contract StealthDeposit {
    using SafeERC20 for IERC20;

    /// @notice Address that can recover stuck tokens
    address public immutable recoveryAddress;

    /// @notice Per-deposit nonce (forwarded to the portal contentHash)
    uint64 public immutable nonce;

    /**
     * @notice Deploy and atomically sweep tokens to the Aztec portal
     * @param _recipientHash The recipient hash for the L2 claim
     * @param _recoveryAddress Stealth recovery address that can recover stuck tokens
     * @param _token The ERC20 token to sweep
     * @param _portal The ObsidionTokenPortal to deposit through
     * @param _nonce Per-deposit nonce (must equal the nonce inside _recipientHash)
     */
    constructor(
        bytes32 _recipientHash,
        address _recoveryAddress,
        address _token,
        address _portal,
        uint64 _nonce
    ) {
        recoveryAddress = _recoveryAddress;
        nonce = _nonce;

        IERC20 token = IERC20(_token);
        uint256 balance = token.balanceOf(address(this));

        if (balance > 0) {
            token.forceApprove(_portal, balance);
            IObsidionTokenPortal(_portal).depositToAztec(_recipientHash, balance, _nonce);
        }
    }

    /**
     * @notice Recover stuck tokens (e.g. wrong token sent to this address)
     * @param _token The token to recover
     * @param _amount The amount to recover
     */
    function recover(address _token, uint256 _amount) external {
        require(msg.sender == recoveryAddress, "only recoveryAddress");
        IERC20(_token).safeTransfer(recoveryAddress, _amount);
    }

    /**
     * @notice Recover ETH forced into the contract (e.g. via selfdestruct/coinbase)
     */
    function recoverETH() external {
        require(msg.sender == recoveryAddress, "only recoveryAddress");
        (bool ok,) = recoveryAddress.call{value: address(this).balance}("");
        require(ok, "ETH transfer failed");
    }
}
