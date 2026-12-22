// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {OxidePortalBase} from "@test/core/OxidePortalBase.t.sol";
import {AccountMetadataRegistry} from "@periphery/AccountMetadataRegistry.sol";
import {HandoverFixtures} from "@test/helpers/HandoverFixtures.sol";

contract MetadataStateHashTest is OxidePortalBase {
  address internal constant RECORD_OWNER = 0x1111111111111111111111111111111111111111;

  function test_absentRecordHashesToZero() public view {
    assertEq(registrationController.metadataStateHash(RECORD_OWNER), bytes32(0));
  }

  function test_matchesTypeScriptGoldenValue() public {
    AccountMetadataRegistry.UserRecord memory record =
      AccountMetadataRegistry.UserRecord(bytes32(uint256(11)), 7, bytes32(uint256(13)), RECORD_OWNER);
    vm.prank(RECORD_OWNER);
    metadataRegistry.setUserRecord(RECORD_OWNER, record, HandoverFixtures.handover("handover"));
    assertEq(
      registrationController.metadataStateHash(RECORD_OWNER),
      0x1acd79d696b7882b91c0ec78c571172a6745141aee61bbfca4c3209913fdb034
    );
  }
}
