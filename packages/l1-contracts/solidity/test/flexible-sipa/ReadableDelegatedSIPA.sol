// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";

struct SIPACall {
  address target;
  uint256 value;
  bool delegate;
  bytes data;
}

struct SIPAAction {
  uint256 deadline;
  SIPACall[] calls;
}

contract ReadableDelegatedSIPA {
  error Expired(uint256 deadline);
  error NotTheKey(address signer);

  receive() external payable {}

  function execute(SIPAAction calldata _action, bytes calldata _signature) external {
    require(block.timestamp <= _action.deadline, Expired(_action.deadline));
    address signer = ECDSA.recover(digest(_action), _signature);
    require(signer == address(this), NotTheKey(signer));

    for (uint256 i = 0; i < _action.calls.length; i++) {
      SIPACall calldata step = _action.calls[i];
      if (step.delegate) {
        Address.functionDelegateCall(step.target, step.data);
      } else {
        Address.functionCallWithValue(step.target, step.data, step.value);
      }
    }
  }

  function digest(SIPAAction calldata _action) public view returns (bytes32) {
    return keccak256(abi.encode(block.chainid, address(this), keccak256(abi.encode(_action))));
  }
}
