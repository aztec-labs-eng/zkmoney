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
 *         Flow:
 *         1. Sender computes the CREATE2 address off-chain (no on-chain tx needed).
 *         2. Sender transfers ERC20 tokens to that address.
 *         3. Anyone (relayer) calls StealthDepositFactory.deploy() which deploys
 *            this contract. The constructor atomically sweeps the tokens.
 *
 *         Privacy: Each deposit uses a unique recipientHash derived from ECDH stealth
 *         keys, making deposits unlinkable even to the same L2 recipient.
 *
 *         Recovery: If tokens get stuck (e.g. wrong token sent), the refundAddress
 *         can call recover() to retrieve them.
 */
contract StealthDeposit {
    using SafeERC20 for IERC20;

    /// @notice Address that can recover stuck tokens
    address public immutable refundAddress;

    /**
     * @notice Deploy and atomically sweep tokens to the Aztec portal
     * @param _recipientHash The recipient hash for the L2 claim
     * @param _refundAddress Address that can recover stuck tokens
     * @param _token The ERC20 token to sweep
     * @param _portal The ObsidionTokenPortal to deposit through
     */
    constructor(bytes32 _recipientHash, address _refundAddress, address _token, address _portal) {
        refundAddress = _refundAddress;

        IERC20 token = IERC20(_token);
        uint256 balance = token.balanceOf(address(this));

        if (balance > 0) {
            token.forceApprove(_portal, balance);
            // Phase C: oxide-shape `deposit(bytes32,uint256,bytes)`. Pass empty
            // predicateAuth — the IPredicate gate is a pass-through today (§5).
            IObsidionTokenPortal(_portal).deposit(_recipientHash, balance, "");
        }
    }

    /**
     * @notice Recover stuck tokens (e.g. wrong token sent to this address)
     * @param _token The token to recover
     * @param _amount The amount to recover
     */
    function recover(address _token, uint256 _amount) external {
        require(msg.sender == refundAddress, "only refundAddress");
        IERC20(_token).safeTransfer(refundAddress, _amount);
    }

    /**
     * @notice Recover ETH forced into the contract (e.g. via selfdestruct/coinbase)
     */
    function recoverETH() external {
        require(msg.sender == refundAddress, "only refundAddress");
        (bool ok,) = refundAddress.call{value: address(this).balance}("");
        require(ok, "ETH transfer failed");
    }
}
