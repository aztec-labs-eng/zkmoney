// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {ObsidionTokenPortal} from "../contracts/ObsidionTokenPortal.sol";
import {IObsidionTokenPortal} from "../contracts/interfaces/IObsidionTokenPortal.sol";

/**
 * @title OxidePortalParity
 * @notice Phase C parity check: the obsidion portal's external surface must
 *         match oxide's `TEEPortal` byte-for-byte where Phase C aligns it.
 *
 *         Expected outputs come from oxide's source at
 *         ~/apps/oxide/l1-contracts/src/oxide/TEEPortal.sol and were computed
 *         via `cast sig` / `cast sig-event` on the literal signatures:
 *
 *           deposit(bytes32,uint256,bytes)         -> 0x1acc8486
 *           Deposit(bytes32,uint256,bytes32,uint256)         -> topic0 0x8154af7b...
 *           WithdrawFromAztec(address,uint256)               -> topic0 0xa0685fcd...
 *
 *         Phase C also expects the obsidion portal `withdraw` selector to end
 *         in a trailing `bytes _teeSignature` argument (§8.4 seam):
 *
 *           withdraw(address,uint256,uint256,uint256,bytes32[],bytes) -> 0x016cb283
 *
 *         These tests pin the function selectors and event topic0s exposed
 *         by `ObsidionTokenPortal`. Phase C renamed `depositToAztec` →
 *         `deposit`, `DepositToAztec` → `Deposit`, dropped `bool withCaller`,
 *         and appended the trailing `bytes _teeSignature` argument to
 *         `withdraw`. Regressing any of those would re-break these tests.
 */
contract OxidePortalParityTest is Test {
  // ---- Selectors -----------------------------------------------------------

  /// @notice oxide's `deposit(bytes32,uint256,bytes)` selector.
  bytes4 internal constant OXIDE_DEPOSIT_SELECTOR = 0x1acc8486;

  /// @notice Phase-C `withdraw(address,uint256,uint256,uint256,bytes32[],bytes)`
  ///         selector. Trailing `bytes _teeSignature` is the §8.4 seam.
  bytes4 internal constant PHASE_C_WITHDRAW_SELECTOR = 0x016cb283;

  // ---- Event topic0s -------------------------------------------------------

  /// @notice oxide's `Deposit(bytes32,uint256,bytes32,uint256)` topic0.
  bytes32 internal constant OXIDE_DEPOSIT_EVENT_TOPIC0 =
    0x8154af7b1b360f500640de68c82af19c52c4ad4189d7a7c7a41506e19a1fdd6c;

  /// @notice oxide's `WithdrawFromAztec(address,uint256)` topic0. Obsidion has
  ///         already emitted this event since Phase A; pinning the topic
  ///         protects against an accidental rename in Phase C.
  bytes32 internal constant OXIDE_WITHDRAW_EVENT_TOPIC0 =
    0xa0685fcd734c51b121db96373b45a08eb1334de2ca5464b4c78210885dbfc430;

  // ---- Selector tests ------------------------------------------------------

  function test_DepositSelectorMatchesOxide() public pure {
    bytes4 obsidionSelector = ObsidionTokenPortal.deposit.selector;
    assertEq(
      obsidionSelector,
      OXIDE_DEPOSIT_SELECTOR,
      "ObsidionTokenPortal.deposit must match oxide deposit(bytes32,uint256,bytes)"
    );
  }

  function test_DepositSelectorOnInterface() public pure {
    bytes4 ifaceSelector = IObsidionTokenPortal.deposit.selector;
    assertEq(
      ifaceSelector,
      OXIDE_DEPOSIT_SELECTOR,
      "IObsidionTokenPortal.deposit must match oxide deposit(bytes32,uint256,bytes)"
    );
  }

  function test_WithdrawSelectorHasTrailingTeeSignature() public pure {
    bytes4 obsidionSelector = ObsidionTokenPortal.withdraw.selector;
    assertEq(
      obsidionSelector,
      PHASE_C_WITHDRAW_SELECTOR,
      "withdraw must end in `bytes _teeSignature` and drop `bool withCaller`"
    );
  }

  function test_WithdrawSelectorOnInterface() public pure {
    bytes4 ifaceSelector = IObsidionTokenPortal.withdraw.selector;
    assertEq(
      ifaceSelector,
      PHASE_C_WITHDRAW_SELECTOR,
      "IObsidionTokenPortal.withdraw must end in `bytes _teeSignature`"
    );
  }

  // ---- Event topic0 tests --------------------------------------------------

  function test_DepositEventTopic0MatchesOxide() public pure {
    bytes32 topic0 = ObsidionTokenPortal.Deposit.selector;
    assertEq(
      topic0,
      OXIDE_DEPOSIT_EVENT_TOPIC0,
      "ObsidionTokenPortal.Deposit topic0 must match oxide Deposit(bytes32,uint256,bytes32,uint256)"
    );
  }

  function test_WithdrawEventTopic0MatchesOxide() public pure {
    bytes32 topic0 = ObsidionTokenPortal.WithdrawFromAztec.selector;
    assertEq(
      topic0,
      OXIDE_WITHDRAW_EVENT_TOPIC0,
      "ObsidionTokenPortal.WithdrawFromAztec topic0 must match oxide WithdrawFromAztec(address,uint256)"
    );
  }
}
