// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

struct Call {
  address target;
  uint256 value;
  bytes data;
}

struct Action {
  Call[] calls;
  address ethBeneficiary;
  uint256 deadline;
  uint256 delegateMask;
}

contract CodelessSIPA {
  constructor() {
    Action memory action = CodelessSIPAFactory(msg.sender).pending();
    _run(action);
    selfdestruct(payable(action.ethBeneficiary));
  }

  function _run(Action memory _action) private {
    Call[] memory _calls = _action.calls;
    for (uint256 i = 0; i < _calls.length; i++) {
      (bool ok, bytes memory result) = (_action.delegateMask >> i) & 1 == 1
        ? _calls[i].target.delegatecall(_calls[i].data)
        : _calls[i].target.call{value: _calls[i].value}(_calls[i].data);
      if (!ok) {
        assembly ("memory-safe") {
          revert(add(result, 0x20), mload(result))
        }
      }
    }
  }
}

contract LingeringSIPA {
  constructor() {
    Action memory action = CodelessSIPAFactory(msg.sender).pending();
    for (uint256 i = 0; i < action.calls.length; i++) {
      (bool ok,) = action.calls[i].target.call{value: action.calls[i].value}(action.calls[i].data);
      require(ok, "call failed");
    }
    assembly ("memory-safe") {
      return(0, 0)
    }
  }
}

contract CodelessSIPAFactory {
  error Expired();

  bool internal immutable DESTRUCTS;

  constructor(bool _destructs) {
    DESTRUCTS = _destructs;
  }

  function predict(address _key) public view returns (address) {
    bytes memory initCode = DESTRUCTS ? type(CodelessSIPA).creationCode : type(LingeringSIPA).creationCode;
    return address(
      uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), _salt(_key), keccak256(initCode)))))
    );
  }

  function digest(Action memory _action) public view returns (bytes32) {
    return keccak256(abi.encode(block.chainid, address(this), keccak256(abi.encode(_action))));
  }

  function sweep(Action calldata _action, bytes calldata _signature) external returns (address sipaAddress) {
    require(block.timestamp <= _action.deadline, Expired());
    address _key = ECDSA.recover(digest(_action), _signature);
    _setPending(abi.encode(_action));
    sipaAddress =
      DESTRUCTS ? address(new CodelessSIPA{salt: _salt(_key)}()) : address(new LingeringSIPA{salt: _salt(_key)}());
    _setPending("");
  }

  function pending() external view returns (Action memory) {
    return abi.decode(_pending(), (Action));
  }

  function _salt(address _key) private pure returns (bytes32) {
    return bytes32(uint256(uint160(_key)));
  }

  function _setPending(bytes memory _data) private {
    assembly ("memory-safe") {
      let length := mload(_data)
      tstore(0, length)
      for { let offset := 0 } lt(offset, length) { offset := add(offset, 32) } {
        tstore(add(1, div(offset, 32)), mload(add(add(_data, 32), offset)))
      }
    }
  }

  function _pending() private view returns (bytes memory data) {
    uint256 length;
    assembly ("memory-safe") {
      length := tload(0)
    }
    data = new bytes(length);
    assembly ("memory-safe") {
      for { let offset := 0 } lt(offset, length) { offset := add(offset, 32) } {
        mstore(add(add(data, 32), offset), tload(add(1, div(offset, 32))))
      }
    }
  }
}
