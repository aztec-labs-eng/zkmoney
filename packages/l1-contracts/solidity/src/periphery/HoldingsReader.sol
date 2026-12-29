// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@oz/token/ERC20/IERC20.sol";

// solhint-disable-next-line oxide/no-comments
/**
 * @title HoldingsReader
 * @notice What each of many addresses holds of each of a few tokens and of ether, in one `eth_call` that names no
 * recipient. It is never deployed: the call runs this constructor, which returns the answer where a deployment returns
 * code. So the calldata carries each address once, in 20 bytes, and the answer only the balances above zero.
 * @dev Read `holder * (tokens.length + 1) + token` is what the holder has of that token, and of ether after the last
 * token. An EVM caps the returned data at the size of a contract's code and charges 200 gas a byte for it. A token read
 * that ran out of gas leaves too little to pay for that, so the call fails instead of reporting that read as failed.
 */
contract HoldingsReader {
  uint256 internal constant ADDRESS_BYTES = 20;

  // solhint-disable-next-line oxide/no-comments
  /**
   * @param _tokens The tokens to read
   * @param _holders The addresses to read, packed
   * Returns `(uint256 timestamp, uint256[] held, bytes failed)`: the block's time, the number and the balance of each
   * read above zero, and a bit for each read, set when the token reverted or returned less than a word.
   */
  constructor(address[] memory _tokens, bytes memory _holders) {
    uint256 perHolder = _tokens.length + 1;
    uint256 reads = _holders.length / ADDRESS_BYTES * perHolder;
    uint256[] memory held = new uint256[](reads * 2);
    bytes memory failed = new bytes((reads + 7) / 8);
    uint256 words = 0;

    for (uint256 read = 0; read < reads; ++read) {
      uint256 token = read % perHolder;
      address holder = _holderAt(_holders, read / perHolder);
      (bool ok, uint256 amount) = token < _tokens.length ? _balanceOf(_tokens[token], holder) : (true, holder.balance);
      if (!ok) {
        failed[read / 8] |= bytes1(uint8(1 << (read % 8)));
      } else if (amount > 0) {
        held[words++] = read;
        held[words++] = amount;
      }
    }

    assembly ("memory-safe") {
      mstore(held, words)
    }
    bytes memory answer = abi.encode(block.timestamp, held, failed);
    assembly ("memory-safe") {
      return(add(answer, 0x20), mload(answer))
    }
  }

  function _holderAt(bytes memory _holders, uint256 _index) private pure returns (address holder) {
    assembly ("memory-safe") {
      holder := shr(96, mload(add(add(_holders, 0x20), mul(_index, ADDRESS_BYTES))))
    }
  }

  // solhint-disable-next-line oxide/no-comments
  /// @dev Calls from scratch memory: a buffer for each of thousands of calls would grow memory, which costs gas.
  function _balanceOf(address _token, address _holder) private view returns (bool ok, uint256 amount) {
    bytes4 selector = IERC20.balanceOf.selector;
    assembly ("memory-safe") {
      mstore(0x00, selector)
      mstore(0x04, _holder)
      ok := staticcall(gas(), _token, 0x00, 0x24, 0x00, 0x20)
      ok := and(ok, gt(returndatasize(), 0x1f))
      amount := mload(0x00)
    }
  }
}
