// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {SettlementEscrow} from "../src/SettlementEscrow.sol";

/// @notice The terms blob as the address preimage carries it, pinned byte for byte. The invoice-scanner encodes
///         the same struct off-chain (`src/pay/settlementEscrow.ts`) and its test holds the same hash, so a drift
///         between the two encodings fails on both sides.
contract SettlementEscrowTermsTest is Test {
  bytes32 internal constant TERMS_HASH = 0x335e2ef77244df7a4e79f31b53b8575b0ad707a1419a622ef56e49b7bb374193;

  function _vector() internal pure returns (SettlementEscrow.Terms memory) {
    return SettlementEscrow.Terms({
      payee: 0x1111111111111111111111111111111111111111,
      outputToken: 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48,
      exactOutput: 312_400_000,
      maxInput: 315.524e18,
      refundTo: 0x2222222222222222222222222222222222222222,
      deadline: 1_800_000_000,
      relayerTip: 0,
      commitment: 0x06514bd597e232d739a7790fbd2aaa56a7b981c413074e6fd0a4f5264cf169e6
    });
  }

  function test_termsEncodeToThePinnedVector() public pure {
    bytes memory encoded = abi.encode(_vector());
    assertEq(encoded.length, 256, "eight static words");
    assertEq(keccak256(encoded), TERMS_HASH, "terms encoding");
  }
}
