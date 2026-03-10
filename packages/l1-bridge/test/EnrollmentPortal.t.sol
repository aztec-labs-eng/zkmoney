// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Test} from "forge-std/Test.sol";
import {EnrollmentPortal} from "../contracts/EnrollmentPortal.sol";

contract EnrollmentPortalTest is Test {
  EnrollmentPortal public portal;
  address public admin;
  address public nonAdmin;

  bytes32 constant USER_ID_HASH = bytes32(uint256(0x1234));
  bytes32 constant PUBKEY_X = bytes32(uint256(0xAAAA));
  bytes32 constant PUBKEY_Y = bytes32(uint256(0xBBBB));
  bytes32 constant TPK_M_HASH = bytes32(uint256(0xCCCC));

  function setUp() public {
    admin = address(this);
    nonAdmin = address(0xBAD);
    portal = new EnrollmentPortal(admin);
  }

  // ── Enrollment ──────────────────────────────────────────────────────

  function test_EnrollUser() public {
    portal.enrollUser(USER_ID_HASH, PUBKEY_X, PUBKEY_Y, TPK_M_HASH, "");

    assertTrue(portal.isEnrolledUser(USER_ID_HASH));

    EnrollmentPortal.Enrollment memory e = portal.getEnrollment(USER_ID_HASH);
    assertTrue(e.active);
    assertEq(e.p256PubkeyX, PUBKEY_X);
    assertEq(e.p256PubkeyY, PUBKEY_Y);
    assertEq(e.tpkMHash, TPK_M_HASH);
    assertEq(e.expiresAt, 0);
    assertGt(e.enrolledAt, 0);
  }

  function test_EnrollUserEmitsEvent() public {
    vm.expectEmit(true, false, false, false);
    emit EnrollmentPortal.UserEnrolled(USER_ID_HASH);

    portal.enrollUser(USER_ID_HASH, PUBKEY_X, PUBKEY_Y, TPK_M_HASH, "");
  }

  function test_EnrollUserOnlyAdmin() public {
    vm.prank(nonAdmin);
    vm.expectRevert("only admin");
    portal.enrollUser(USER_ID_HASH, PUBKEY_X, PUBKEY_Y, TPK_M_HASH, "");
  }

  // ── Revocation ──────────────────────────────────────────────────────

  function test_RevokeUser() public {
    portal.enrollUser(USER_ID_HASH, PUBKEY_X, PUBKEY_Y, TPK_M_HASH, "");
    assertTrue(portal.isEnrolledUser(USER_ID_HASH));

    portal.revokeUser(USER_ID_HASH);
    assertFalse(portal.isEnrolledUser(USER_ID_HASH));

    // Data should still exist but active = false
    EnrollmentPortal.Enrollment memory e = portal.getEnrollment(USER_ID_HASH);
    assertFalse(e.active);
    assertEq(e.p256PubkeyX, PUBKEY_X);
  }

  function test_RevokeUserEmitsEvent() public {
    portal.enrollUser(USER_ID_HASH, PUBKEY_X, PUBKEY_Y, TPK_M_HASH, "");

    vm.expectEmit(true, false, false, false);
    emit EnrollmentPortal.UserRevoked(USER_ID_HASH);

    portal.revokeUser(USER_ID_HASH);
  }

  function test_RevokeUserOnlyAdmin() public {
    portal.enrollUser(USER_ID_HASH, PUBKEY_X, PUBKEY_Y, TPK_M_HASH, "");

    vm.prank(nonAdmin);
    vm.expectRevert("only admin");
    portal.revokeUser(USER_ID_HASH);
  }

  // ── View functions ──────────────────────────────────────────────────

  function test_IsEnrolledUserReturnsFalseForUnknown() public view {
    assertFalse(portal.isEnrolledUser(bytes32(uint256(0x9999))));
  }

  function test_GetEnrollmentReturnsZeroForUnknown() public view {
    EnrollmentPortal.Enrollment memory e = portal.getEnrollment(bytes32(uint256(0x9999)));
    assertFalse(e.active);
    assertEq(e.enrolledAt, 0);
    assertEq(e.p256PubkeyX, bytes32(0));
  }

  function test_AdminIsSetCorrectly() public view {
    assertEq(portal.admin(), admin);
  }

  // ── Re-enrollment ──────────────────────────────────────────────────

  function test_ReEnrollAfterRevocation() public {
    portal.enrollUser(USER_ID_HASH, PUBKEY_X, PUBKEY_Y, TPK_M_HASH, "");
    portal.revokeUser(USER_ID_HASH);
    assertFalse(portal.isEnrolledUser(USER_ID_HASH));

    // Re-enroll with new keys
    bytes32 newPubkeyX = bytes32(uint256(0xDDDD));
    bytes32 newPubkeyY = bytes32(uint256(0xEEEE));
    portal.enrollUser(USER_ID_HASH, newPubkeyX, newPubkeyY, TPK_M_HASH, "");

    assertTrue(portal.isEnrolledUser(USER_ID_HASH));
    EnrollmentPortal.Enrollment memory e = portal.getEnrollment(USER_ID_HASH);
    assertEq(e.p256PubkeyX, newPubkeyX);
    assertEq(e.p256PubkeyY, newPubkeyY);
  }
}
