// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {TEEPortal} from "@oxide/TEEPortal.sol";
import {MockPredicate} from "@shared-l1/mocks/MockPredicate.sol";

/**
 * @title TEEPortalCompileGate
 * @notice Forces Forge to compile the vendored `TEEPortal` and `MockPredicate`
 *         so their artifacts land under `out/TEEPortal.sol/TEEPortal.json` and
 *         `out/MockPredicate.sol/MockPredicate.json` — `packages/l1-bridge/src/deploy.ts`
 *         loads those at runtime via `loadArtifact`.
 *
 *         No real assertions yet — `OxidePortalParity.t.sol` and the sandbox
 *         E2E flow cover the on-chain behavior. The bound on this test is
 *         "the deploy script can find the bytecode it needs."
 */
contract TEEPortalCompileGateTest is Test {
  function test_VendoredArtifactsAreReachable() public pure {
    // Reference both contracts so the compiler doesn't skip them.
    bytes memory portalCreationCode = type(TEEPortal).creationCode;
    bytes memory predicateCreationCode = type(MockPredicate).creationCode;
    assertGt(portalCreationCode.length, 0, "TEEPortal creation code missing");
    assertGt(predicateCreationCode.length, 0, "MockPredicate creation code missing");
  }
}
