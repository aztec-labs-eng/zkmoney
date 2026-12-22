// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;
import {Vm} from "forge-std/Vm.sol";

library RelayerTransaction {
  Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
  uint256 internal constant TX_INTRINSIC_GAS = 21_000;

  function lastTxGas(bytes memory _calldata) internal returns (uint256) {
    Vm.Gas memory g = VM.lastCallGas();
    uint256 total = TX_INTRINSIC_GAS + calldataGas(_calldata) + uint256(g.gasTotalUsed);
    uint256 refund = uint256(int256(g.gasRefunded));
    return total - (refund < total / 5 ? refund : total / 5);
  }

  function calldataGas(bytes memory _data) internal pure returns (uint256 total) {
    for (uint256 i = 0; i < _data.length; i++) {
      total += _data[i] == 0 ? 4 : 16;
    }
  }
}
