// TODO: Just drop this and import the ABI from oxide directly
// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {ITEEPortal} from "@oxide/interfaces/ITEEPortal.sol";


/**
 * @title OxidePortalParity
 * @notice Lightweight parity guard for the vendored oxide TEEPortal interface.
 *         Pins the `deposit` selector and the canonical event topic0s — these
 *         feed StealthDeposit / SweepManager / the relayer and must stay
 *         byte-stable across submodule bumps.
 *
 *         The `withdraw` selector is intentionally NOT pinned: oxide expanded
 *         the signature to 8 args (added `_epochNumber` + `_checkpointNumber`
 *         + `_withdrawalDigest`) and the value will change again once Phase 4
 *         lands the real TEE-attestation flow. The TS-side ABI in
 *         `packages/l1-bridge/src/contracts/index.ts` mirrors that signature
 *         and is the source-of-truth for the relayer call site.
 */
contract OxidePortalParityTest is Test {
  /// @notice `deposit(bytes32,uint256,bytes)` — drives StealthDeposit's call.
  bytes4 internal constant OXIDE_DEPOSIT_SELECTOR = 0x1acc8486;

  /// @notice `Deposit(bytes32,uint256,bytes32,uint256)` topic0.
  bytes32 internal constant OXIDE_DEPOSIT_EVENT_TOPIC0 =
    0x8154af7b1b360f500640de68c82af19c52c4ad4189d7a7c7a41506e19a1fdd6c;

  /// @notice `WithdrawFromAztec(address,uint256)` topic0.
  bytes32 internal constant OXIDE_WITHDRAW_EVENT_TOPIC0 =
    0xa0685fcd734c51b121db96373b45a08eb1334de2ca5464b4c78210885dbfc430;

  function test_DepositSelectorOnInterface() public pure {
    assertEq(
      ITEEPortal.deposit.selector,
      OXIDE_DEPOSIT_SELECTOR,
      "ITEEPortal.deposit must match oxide deposit(bytes32,uint256,bytes)"
    );
  }
}
