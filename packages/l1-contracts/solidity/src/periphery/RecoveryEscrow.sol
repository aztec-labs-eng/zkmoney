// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {NATIVE_ETH} from "@periphery/MainnetAddresses.sol";

// solhint-disable-next-line oxide/no-comments
/// @notice Holds a refund, in a token or `NATIVE_ETH`, until its owner recovers it. Its address hides the owner.
contract RecoveryEscrow {
  using SafeERC20 for IERC20;

  error RecoveryEscrow__NotFactory();
  error RecoveryEscrow__EmptyBalance();
  error RecoveryEscrow__EthTransferFailed();

  event EscrowRecovered(address indexed token, address indexed target, uint256 amount);

  address private immutable FACTORY = msg.sender;

  receive() external payable {}

  function recover(address _token, address _target) external {
    require(msg.sender == FACTORY, RecoveryEscrow__NotFactory());
    uint256 balance = _token == NATIVE_ETH ? address(this).balance : IERC20(_token).balanceOf(address(this));
    require(balance > 0, RecoveryEscrow__EmptyBalance());
    if (_token == NATIVE_ETH) {
      (bool success,) = _target.call{value: balance}("");
      require(success, RecoveryEscrow__EthTransferFailed());
    } else {
      IERC20(_token).safeTransfer(_target, balance);
    }
    emit EscrowRecovered(_token, _target, balance);
  }
}
