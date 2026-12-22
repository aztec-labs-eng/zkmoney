// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {SafeERC20} from "@oz/token/ERC20/utils/SafeERC20.sol";
import {IExecutor} from "@core/interfaces/IExecutor.sol";

/// @notice Pays a release of `TOKEN` to the `(recipient, relayerTip)` of its user payload and the packed tip recipient.
contract MockPayoutExecutor is IExecutor {
  using SafeERC20 for IERC20;

  IERC20 internal immutable TOKEN;

  constructor(IERC20 _token) {
    TOKEN = _token;
  }

  function execute(IExecutor.Flow, uint256 _amount, bytes calldata _userPayload, bytes calldata _relayerPayload)
    external
  {
    (address recipient, uint256 relayerTip) = abi.decode(_userPayload, (address, uint256));
    TOKEN.safeTransfer(recipient, _amount - relayerTip);
    TOKEN.safeTransfer(address(bytes20(_relayerPayload)), relayerTip);
  }
}
