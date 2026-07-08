// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {OxidePortal} from "@core/OxidePortal.sol";
import {Pool} from "@periphery/Pool.sol";

/**
 * @title TEEPortalCompileGate
 * @notice Forces Forge to compile the vendored `OxidePortal` and periphery `Pool`
 *         so their artifacts land under `out/OxidePortal.sol/OxidePortal.json` and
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
    bytes memory portalCreationCode = type(OxidePortal).creationCode;
    bytes memory poolCreationCode = type(Pool).creationCode;
    assertGt(portalCreationCode.length, 0, "OxidePortal creation code missing");
    assertGt(poolCreationCode.length, 0, "Pool creation code missing");
  }
}
