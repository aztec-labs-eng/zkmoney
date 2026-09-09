// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IUniversalRouter} from "@uniswap/universal-router/contracts/interfaces/IUniversalRouter.sol";
import {SettlementEscrow} from "./SettlementEscrow.sol";

/// @notice Permissionless deploy-and-run entry point for `SettlementEscrow` clones (salt 0, uniqueness from the terms
///         blob). `predictEscrowAddress` gives the payer somewhere to send funds before any code exists there; `settle`
///         and `refund` deploy the clone on first use.
///
///         Both entry points are open to anyone. Whoever calls pays the L1 gas and takes `relayerTip` out of the input
///         token, so a third party can be paid to finish a settlement the payer has walked away from. With the tip at
///         zero the operator submitting on the payer's behalf simply absorbs the gas, and the payer can always call
///         either entry point themselves.
///
///         `settle` reverts on an unfunded escrow rather than no-oping: a caller learns immediately that the money has
///         not arrived, and no observer can mistake a silent return for a paid invoice.
contract SettlementEscrowFactory {
  address public immutable IMPLEMENTATION;

  event SettlementSettled(address indexed escrow, bytes32 indexed commitment, address caller);
  event SettlementRefunded(address indexed escrow, bytes32 indexed commitment, address caller);

  /// @dev Self-deploys the implementation so it is discoverable off-chain at this factory's nonce 1.
  constructor(IERC20 _inputToken, address _usdc, IUniversalRouter _router) {
    IMPLEMENTATION = address(new SettlementEscrow(_inputToken, _usdc, _router));
  }

  /// @notice Pay the invoice committed to `_terms`, tipping the caller.
  function settle(SettlementEscrow.Terms calldata _terms) external returns (address escrow) {
    escrow = _deploy(_terms);
    SettlementEscrow(escrow).settle(msg.sender);
    emit SettlementSettled(escrow, _terms.commitment, msg.sender);
  }

  /// @notice Return the escrow's input balance to the payer, tipping the caller.
  function refund(SettlementEscrow.Terms calldata _terms) external returns (address escrow) {
    escrow = _deploy(_terms);
    SettlementEscrow(escrow).refund(msg.sender);
    emit SettlementRefunded(escrow, _terms.commitment, msg.sender);
  }

  /// @notice Return a misdirected token to the payer.
  function rescue(SettlementEscrow.Terms calldata _terms, IERC20 _token) external returns (address escrow) {
    escrow = _deploy(_terms);
    SettlementEscrow(escrow).rescue(_token);
  }

  /// @notice The deterministic escrow address for `_terms`, whether or not it is deployed.
  function predictEscrowAddress(SettlementEscrow.Terms calldata _terms) public view returns (address) {
    return Clones.predictDeterministicAddressWithImmutableArgs(IMPLEMENTATION, abi.encode(_terms), bytes32(0));
  }

  /// @dev An observer can trigger deployment but cannot choose the deployed code: CREATE2 commits this factory, the
  ///      fixed salt, and clone init code containing IMPLEMENTATION plus _terms. Existing code at the predicted
  ///      address is therefore the canonical escrow for these exact terms and is safe to reuse.
  function _deploy(SettlementEscrow.Terms calldata _terms) private returns (address escrow) {
    escrow = predictEscrowAddress(_terms);
    if (escrow.code.length == 0) {
      Clones.cloneDeterministicWithImmutableArgs(IMPLEMENTATION, abi.encode(_terms), bytes32(0));
    }
  }
}
