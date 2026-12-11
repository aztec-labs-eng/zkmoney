// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

contract GolfedSIPA {
  constructor() {
    assembly {
      if iszero(staticcall(gas(), caller(), 0, 0, 0, 0)) { revert(0, 0) }
      let size := returndatasize()
      returndatacopy(0, 0, size)
      for { let pos := 25 } lt(pos, size) {} {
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
      selfdestruct(shr(96, mload(5)))
    }
  }
}

contract GolfedSIPAFactory {
  error Expired();

  function predict(address _key) external view returns (address) {
    bytes32 initCodeHash = keccak256(type(GolfedSIPA).creationCode);
    return
      address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), _salt(_key), initCodeHash)))));
  }

  function digest(bytes calldata _action) public view returns (bytes32) {
    return keccak256(abi.encode(block.chainid, address(this), keccak256(_action)));
  }

  function sweep(bytes calldata _action, bytes calldata _signature) external returns (address sipaAddress) {
    require(block.timestamp <= uint40(bytes5(_action[:5])), Expired());
    bytes32 salt = _salt(ECDSA.recover(digest(_action), _signature));
    bytes memory initCode = type(GolfedSIPA).creationCode;
    assembly {
      let length := _action.length
      tstore(0, length)
      for { let offset := 0 } lt(offset, length) { offset := add(offset, 32) } {
        tstore(add(1, shr(5, offset)), calldataload(add(_action.offset, offset)))
      }
      sipaAddress := create2(0, add(initCode, 32), mload(initCode), salt)
      if iszero(sipaAddress) {
        returndatacopy(0, 0, returndatasize())
        revert(0, returndatasize())
      }
      tstore(0, 0)
    }
  }

  fallback() external {
    assembly {
      let length := tload(0)
      for { let offset := 0 } lt(offset, length) { offset := add(offset, 32) } {
        mstore(offset, tload(add(1, shr(5, offset))))
      }
      return(0, length)
    }
  }

  function _salt(address _key) private pure returns (bytes32) {
    return bytes32(uint256(uint160(_key)));
  }
}
