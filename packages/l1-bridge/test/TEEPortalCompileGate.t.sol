// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {TEEPortal} from "@core/TEEPortal.sol";
import {Pool} from "@periphery/Pool.sol";

/**
 * @title TEEPortalCompileGate
 * @notice Forces Forge to compile the vendored `TEEPortal` and periphery `Pool`
 *         so their artifacts land under `out/TEEPortal.sol/TEEPortal.json` and
 *         `out/Pool.sol/Pool.json` — `packages/l1-bridge/src/deploy.ts`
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
    bytes memory poolCreationCode = type(Pool).creationCode;
    assertGt(portalCreationCode.length, 0, "TEEPortal creation code missing");
    assertGt(poolCreationCode.length, 0, "Pool creation code missing");
  }
}
