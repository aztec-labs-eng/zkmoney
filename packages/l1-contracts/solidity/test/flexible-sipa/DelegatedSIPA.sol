// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

contract DelegatedSIPA {
  error Expired();
  error NotTheKey();

  receive() external payable {}

  function execute(bytes calldata _action, bytes calldata _signature) external {
    require(block.timestamp <= uint40(bytes5(_action[:5])), Expired());
    bytes32 digest = keccak256(abi.encode(block.chainid, address(this), keccak256(_action)));
    require(ECDSA.recover(digest, _signature) == address(this), NotTheKey());
    assembly {
      let size := _action.length
      let start := mload(0x40)
      calldatacopy(start, _action.offset, size)
      let end := add(start, size)
      for { let pos := add(start, 25) } lt(pos, end) {} {
        let word := mload(pos)
        let flags := and(shr(80, word), 0xffff)
        let length := and(flags, 0x3fff)
        pos := add(pos, 22)
        let ok
        switch and(flags, 0x4000)
        case 0 {
          let value := 0
          if and(flags, 0x8000) { value := selfbalance() }
          ok := call(gas(), shr(96, word), value, pos, length, 0, 0)
        }
        default { ok := delegatecall(gas(), shr(96, word), pos, length, 0, 0) }
        if iszero(ok) {
          returndatacopy(0, 0, returndatasize())
          revert(0, returndatasize())
        }
        pos := add(pos, length)
      }
    }
  }
}
