// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";

// Phase 0 check (oxide-integration.md §0.1.3): the @oxide/ and @aztec/
// remappings resolve. Importing the symbols here is enough to fail at
// compile time if the remap is missing.
import {ITEEPortal} from "@oxide/interfaces/ITEEPortal.sol";
import {Hash} from "@aztec/core/libraries/crypto/Hash.sol";

contract OxideRemapTest is Test {
  function test_oxide_remap_resolves() public pure {
    // Touch the imported symbols so the optimizer can't strip the imports.
    bytes4 sig = ITEEPortal.deposit.selector;
    assertEq(uint32(sig), 0x1acc8486);
  }

  function test_aztec_remap_resolves() public pure {
    // sha256ToField mirrors oxide's primitive — verify the lib is reachable.
    bytes32 h = Hash.sha256ToField(bytes("oxide-integration-phase-0"));
    assertTrue(h != bytes32(0));
  }
}
