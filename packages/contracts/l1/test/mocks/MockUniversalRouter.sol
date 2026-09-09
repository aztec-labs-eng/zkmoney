// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Commands} from "@uniswap/universal-router/contracts/libraries/Commands.sol";
import {ActionConstants} from "@uniswap/v4-periphery/src/libraries/ActionConstants.sol";
import {MockERC20} from "./MockERC20.sol";

/// @notice A UniversalRouter stand-in that decodes `V3_SWAP_EXACT_OUT` and `SWEEP` the way the real Dispatcher does
///         and enforces the same two bounds, so a test exercises the encoding the escrow actually emits. Pricing is a
///         settable constant rather than a pool.
contract MockUniversalRouter {
  using SafeERC20 for IERC20;

  error MockRouter__TransactionDeadlinePassed();
  error MockRouter__LengthMismatch();
  error MockRouter__UnsupportedCommand(uint8 command);
  error MockRouter__V3TooMuchRequested();
  error MockRouter__DeadPool();

  /// @notice Input base units per output base unit, scaled 1e18.
  uint256 public inputPerOutputWad = 1e18;
  bool public deadPool;

  function setInputPerOutputWad(uint256 _wad) external {
    inputPerOutputWad = _wad;
  }

  function setDeadPool(bool _dead) external {
    deadPool = _dead;
  }

  function execute(bytes calldata _commands, bytes[] calldata _inputs, uint256 _deadline) external payable {
    require(block.timestamp <= _deadline, MockRouter__TransactionDeadlinePassed());
    require(_commands.length == _inputs.length, MockRouter__LengthMismatch());

    for (uint256 i = 0; i < _commands.length; i++) {
      uint8 command = uint8(_commands[i]) & 0x7f;
      if (command == uint8(Commands.V3_SWAP_EXACT_OUT)) {
        _exactOut(_inputs[i]);
      } else if (command == uint8(Commands.SWEEP)) {
        _sweep(_inputs[i]);
      } else {
        revert MockRouter__UnsupportedCommand(command);
      }
    }
  }

  function _exactOut(bytes calldata _input) private {
    require(!deadPool, MockRouter__DeadPool());
    (address recipient, uint256 amountOut, uint256 amountInMax, bytes memory path, bool payerIsUser) =
      abi.decode(_input, (address, uint256, uint256, bytes, bool));
    require(!payerIsUser, MockRouter__UnsupportedCommand(uint8(Commands.V3_SWAP_EXACT_OUT)));

    // Exact-output paths run output token first.
    (address tokenOut, address tokenIn) = _decodeFirstPool(path);

    uint256 amountIn = (amountOut * inputPerOutputWad + 1e18 - 1) / 1e18;
    require(amountIn <= amountInMax, MockRouter__V3TooMuchRequested());

    IERC20(tokenIn).safeTransfer(address(0xdead), amountIn);
    MockERC20(tokenOut).mint(recipient, amountOut);
  }

  function _sweep(bytes calldata _input) private {
    (address token, address recipient, uint256 amountMinimum) = abi.decode(_input, (address, address, uint256));
    if (recipient == ActionConstants.MSG_SENDER) recipient = msg.sender;
    else if (recipient == ActionConstants.ADDRESS_THIS) recipient = address(this);

    uint256 balance = IERC20(token).balanceOf(address(this));
    require(balance >= amountMinimum, MockRouter__V3TooMuchRequested());
    if (balance > 0) IERC20(token).safeTransfer(recipient, balance);
  }

  function _decodeFirstPool(bytes memory _path) private pure returns (address first, address second) {
    require(_path.length == 43, MockRouter__LengthMismatch());
    assembly {
      first := shr(96, mload(add(_path, 0x20)))
      second := shr(96, mload(add(_path, 0x37)))
    }
  }
}
