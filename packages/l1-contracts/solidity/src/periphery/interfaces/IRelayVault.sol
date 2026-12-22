// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IRollup} from "@aztec/core/interfaces/IRollup.sol";

// solhint-disable-next-line oxide/no-comments
/// @notice What the periphery calls on aztec-relay's RelayVault.
interface IRelayVault {
  function ROLLUP() external view returns (IRollup);

  function deposit(bytes32 _app, uint256 _amount) external;
}
