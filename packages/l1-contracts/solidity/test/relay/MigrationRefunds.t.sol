// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {OxidePortalBase} from "@test/core/OxidePortalBase.t.sol";
import {MigrationRelay} from "@test/periphery/migration/MigrationRelay.sol";
import {V5MigrationRelay} from "@test/periphery/migration/v5/V5MigrationRelay.sol";
import {V5OxideConstants} from "@test/periphery/migration/v5/V5OxideConstants.sol";
import {RelayGasLimits} from "@test/relay/RelayGasLimits.sol";
import {RelayHarness, RelaySpec} from "@test/relay/RelayHarness.sol";

/// A refund from the frozen v5 portal, relayed to the portal itself: its migration executor deposits the refund into
/// the new portal in the same call. The v5 portal's verifiers are mocks, so each row adds the real verifier's gas.
/// forge-config: default.isolate = true
contract MigrationRefundRelayGasTest is V5MigrationRelay, RelayHarness {
  /// The payload tips nobody, and the executor then ignores who the relayer payload names.
  address internal constant NO_TIP_RECIPIENT = address(0xD15C);
  uint256 internal constant UNPROCESSED_DEPOSIT = V5_DEPOSIT_AMOUNT - V5_FPC_FUNDING_CUT;

  function setUp() public override(OxidePortalBase, V5MigrationRelay) {
    V5MigrationRelay.setUp();
    _deployRelay();
  }

  function test_GivenOneFrozenNote_ThenTheRefundHoldsItsLimit() external {
    _refund(
      "frozen notes, 1 note",
      _v5FrozenNotesCall(1, MIGRATION_AMOUNT, 0, NO_TIP_RECIPIENT, 1),
      MIGRATION_AMOUNT,
      _frozenNotesVerificationGas(),
      RelayGasLimits.MIGRATION_FROZEN_NOTES_ONE_NOTE
    );
  }

  function test_GivenTheMostFrozenNotesOfOneProof_ThenTheRefundHoldsItsLimit() external {
    _refund(
      "frozen notes, 10 notes",
      _v5FrozenNotesCall(1, MIGRATION_AMOUNT, 0, NO_TIP_RECIPIENT, V5OxideConstants.MAX_FROZEN_NOTES_PER_REFUND),
      MIGRATION_AMOUNT,
      _frozenNotesVerificationGas(),
      RelayGasLimits.MIGRATION_FROZEN_NOTES_TEN_NOTES
    );
  }

  function test_GivenAFrozenDeposit_ThenTheRefundHoldsItsLimit() external {
    _refund(
      "frozen deposit",
      _v5FrozenDepositCall(1, MIGRATION_AMOUNT, 0, NO_TIP_RECIPIENT),
      MIGRATION_AMOUNT,
      _frozenDepositVerificationGas(),
      RelayGasLimits.MIGRATION_FROZEN_DEPOSIT
    );
  }

  function test_GivenAnUnprocessedDeposit_ThenTheRefundHoldsItsLimit() external {
    _refund(
      "unprocessed deposit",
      _v5UnprocessedDepositCall(1, 0, NO_TIP_RECIPIENT),
      UNPROCESSED_DEPOSIT,
      _unprocessedDepositVerificationGas(),
      RelayGasLimits.MIGRATION_UNPROCESSED_DEPOSIT
    );
  }

  /// Relays the refund call and adds the real verifier's gas to what the mock verifier's run measures.
  function _refund(
    string memory _variant,
    bytes memory _callData,
    uint256 _amount,
    uint256 _verificationGas,
    uint64 _limit
  ) internal {
    RelaySpec memory refund = _spec(address(v5Portal), _callData);
    refund.unstagedGas = _verificationGas;
    uint256 held = _destinationBalance();

    _measureFlow(
      "migration refund",
      string.concat(_variant, ", with the verifier's ", vm.toString(_verificationGas), " gas"),
      "-",
      refund,
      _limit,
      RelayGasLimits.MIGRATION_CAP
    );

    assertEq(_destinationBalance(), held + _amount, "the new portal gets the refund");
  }

  function _setupOutbox() internal override(MigrationRelay, RelayHarness) {
    RelayHarness._setupOutbox();
  }
}
