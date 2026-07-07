// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {HonkVerificationKey, Honk, PAIRING_POINTS_SIZE} from "@generated/ResolverVerifier.sol";

/**
 * @title ResolverVerifierLayoutGate
 * @notice Pins the external public-input arity of the vendored oxide
 *         `ResolverVerifier` (the SIPA name resolver's honk verifier) at 12.
 *
 *         `verify()` accepts a proof only when
 *         `publicInputs.length == vk.publicInputsSize - PAIRING_POINTS_SIZE`
 *         (`ResolverVerifier.sol`), so an external caller must supply exactly
 *         that many field elements — 20 total minus 8 internal pairing points.
 *         The resolver-query client reads this count when it assembles inputs
 *         for `Registry.resolveWithProof`; if an oxide bump reshapes the
 *         circuit's public-input layout, this gate fails before that client is
 *         built against a stale arity.
 *
 *         Import-only: no deploy, no `new`. `loadVerificationKey()` is an
 *         `internal pure` library function, reached here via a qualified call.
 */
contract ResolverVerifierLayoutGateTest is Test {
  function test_ExternalPublicInputArityIsTwelve() public pure {
    Honk.VerificationKey memory vk = HonkVerificationKey.loadVerificationKey();
    assertEq(
      vk.publicInputsSize - PAIRING_POINTS_SIZE, 12, "ResolverVerifier external public-input arity drifted from 12"
    );
  }
}
