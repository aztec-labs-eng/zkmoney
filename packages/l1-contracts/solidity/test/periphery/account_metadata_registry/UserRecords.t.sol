// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;
import {RegistriesTestBase} from "@test/periphery/registries/RegistriesTestBase.sol";
import {AccountMetadataRegistry} from "@periphery/AccountMetadataRegistry.sol";
import {INameRegistry} from "@periphery/interfaces/INameRegistry.sol";
import {Errors} from "@periphery/Errors.sol";

contract AccountMetadataRegistryConstructionTest is RegistriesTestBase {
  function test_constructorWiresNameRegistry() public view {
    assertEq(address(metadataRegistry.NAME_REGISTRY()), address(nameRegistry));
  }

  function test_constructorRevertsOnZeroNameRegistry() public {
    vm.expectRevert(Errors.AccountMetadataRegistry__ZeroNameRegistry.selector);
    new AccountMetadataRegistry(INameRegistry(address(0)));
  }

  function test_lengthsMatchTheHandoverLayout() public view {
    assertEq(metadataRegistry.HANDOVER_BYTES(), HANDOVER_BYTES);
    assertEq(metadataRegistry.PUBLIC_KEY_BYTES(), PUBLIC_KEY_BYTES);
  }
}

abstract contract UserRecordsTestBase is RegistriesTestBase {
  function _assertStored(address user, AccountMetadataRegistry.UserRecord memory expected) internal view {
    AccountMetadataRegistry.UserRecord memory stored = metadataRegistry.getUserRecord(user);
    assertEq(stored.l2Address, expected.l2Address);
    assertEq(stored.rollupVersion, expected.rollupVersion);
    assertEq(stored.sharedSecretCommitment, expected.sharedSecretCommitment);
    assertEq(stored.resolverOperator, expected.resolverOperator);
  }

  function _expectHandoverLength(uint256 expected, uint256 actual) internal {
    vm.expectRevert(
      abi.encodeWithSelector(Errors.AccountMetadataRegistry__InvalidHandoverLength.selector, expected, actual)
    );
  }
}

contract SetRecordTest is UserRecordsTestBase {
  function test_userWritesOwnRecordAndEmitsTheHandover() public {
    AccountMetadataRegistry.UserRecord memory record = _recordFixture();
    bytes memory handover = _handover();
    vm.expectEmit(address(metadataRegistry));
    emit AccountMetadataRegistry.UserRecordUpdated(userAddr, record);
    vm.expectEmit(address(metadataRegistry));
    emit AccountMetadataRegistry.ResolverSharedSecretSealed(userAddr, resolverOperatorAddr, handover);
    vm.prank(userAddr);
    metadataRegistry.setUserRecord(userAddr, record, handover);

    _assertStored(userAddr, record);
    assertTrue(metadataRegistry.hasUserRecord(userAddr));
  }

  function test_controllerWritesRecordForUser() public {
    _setUserRecord(userAddr, _recordFixture());
    _assertStored(userAddr, _recordFixture());
  }

  function test_strangerCannotWriteForUser() public {
    vm.expectRevert(abi.encodeWithSelector(Errors.AccountMetadataRegistry__Unauthorized.selector, userAddr2, userAddr));
    vm.prank(userAddr2);
    metadataRegistry.setUserRecord(userAddr, _recordFixture(), _handover());
  }

  function test_registryOwnerCannotWriteForUser() public {
    vm.expectRevert(
      abi.encodeWithSelector(Errors.AccountMetadataRegistry__Unauthorized.selector, registryOwner, userAddr)
    );
    vm.prank(registryOwner);
    metadataRegistry.setUserRecord(userAddr, _recordFixture(), _handover());
  }

  function test_userWithoutNameCanWrite() public {
    assertEq(nameRegistry.nameOf(userAddr), bytes32(0));
    vm.prank(userAddr);
    metadataRegistry.setUserRecord(userAddr, _recordFixture(), _handover());
    assertTrue(metadataRegistry.hasUserRecord(userAddr));
  }

  function test_hasRecordFalseByDefault() public {
    assertFalse(metadataRegistry.hasUserRecord(userAddr));
    vm.expectRevert(abi.encodeWithSelector(Errors.AccountMetadataRegistry__UserRecordNotFound.selector, userAddr));
    metadataRegistry.getUserRecord(userAddr);
  }

  function test_revertsOnZeroSharedSecretCommitment() public {
    AccountMetadataRegistry.UserRecord memory record = _recordFixture();
    record.sharedSecretCommitment = bytes32(0);
    vm.expectRevert(Errors.AccountMetadataRegistry__ZeroSharedSecretCommitment.selector);
    vm.prank(userAddr);
    metadataRegistry.setUserRecord(userAddr, record, _handover());
  }

  function test_createRequiresAHandover() public {
    _expectHandoverLength(HANDOVER_BYTES, 0);
    vm.prank(userAddr);
    metadataRegistry.setUserRecord(userAddr, _recordFixture(), "");
  }

  function testFuzz_createRequiresTheExactHandoverLength(uint256 length) public {
    length = bound(length, 0, 2 * HANDOVER_BYTES);
    vm.assume(length != HANDOVER_BYTES);
    _expectHandoverLength(HANDOVER_BYTES, length);
    vm.prank(userAddr);
    metadataRegistry.setUserRecord(userAddr, _recordFixture(), new bytes(length));
  }

  function test_controllerFollowsNameRegistryPointer() public {
    address next = makeAddr("nextController");
    vm.prank(registryOwner);
    nameRegistry.updateRegistrationController(next);

    vm.expectRevert(
      abi.encodeWithSelector(
        Errors.AccountMetadataRegistry__Unauthorized.selector, registrationControllerAddr, userAddr
      )
    );
    vm.prank(registrationControllerAddr);
    metadataRegistry.setUserRecord(userAddr, _recordFixture(), _handover());

    vm.prank(next);
    metadataRegistry.setUserRecord(userAddr, _recordFixture(), _handover());
    assertTrue(metadataRegistry.hasUserRecord(userAddr));
  }
}

contract OverwriteRecordTest is UserRecordsTestBase {
  function setUp() public override {
    super.setUp();
    _setUserRecord(userAddr, _recordFixture());
  }

  function test_keepingTheSharedSecretNeedsNoHandover() public {
    AccountMetadataRegistry.UserRecord memory next = _recordFixture();
    next.l2Address = keccak256("alice-l2-v2");
    next.rollupVersion = ROLLUP_VERSION + 1;

    vm.recordLogs();
    vm.prank(userAddr);
    metadataRegistry.setUserRecord(userAddr, next, "");

    _assertStored(userAddr, next);
    assertEq(vm.getRecordedLogs().length, 1);
  }

  function test_keepingTheSharedSecretReSealsItWithAHandover() public {
    bytes memory handover = _handover("handover-v2");

    vm.expectEmit(address(metadataRegistry));
    emit AccountMetadataRegistry.ResolverSharedSecretSealed(userAddr, resolverOperatorAddr, handover);
    vm.prank(userAddr);
    metadataRegistry.setUserRecord(userAddr, _recordFixture(), handover);

    _assertStored(userAddr, _recordFixture());
  }

  function testFuzz_aReSealRequiresTheExactHandoverLength(uint256 length) public {
    length = bound(length, 1, 2 * HANDOVER_BYTES);
    vm.assume(length != HANDOVER_BYTES);
    _expectHandoverLength(HANDOVER_BYTES, length);
    vm.prank(userAddr);
    metadataRegistry.setUserRecord(userAddr, _recordFixture(), new bytes(length));
  }

  function test_newSharedSecretCommitmentRequiresAHandover() public {
    AccountMetadataRegistry.UserRecord memory next = _recordFixture();
    next.sharedSecretCommitment = keccak256("alice-shared-secret-commitment-v2");
    _expectHandoverLength(HANDOVER_BYTES, 0);
    vm.prank(userAddr);
    metadataRegistry.setUserRecord(userAddr, next, "");
  }

  function test_newResolverOperatorRequiresAHandover() public {
    AccountMetadataRegistry.UserRecord memory next = _recordFixture();
    next.resolverOperator = makeAddr("newResolverOperator");
    _expectHandoverLength(HANDOVER_BYTES, 0);
    vm.prank(userAddr);
    metadataRegistry.setUserRecord(userAddr, next, "");
  }

  function test_newSharedSecretEmitsTheHandoverForTheRecordOperator() public {
    AccountMetadataRegistry.UserRecord memory next = _recordFixture();
    next.sharedSecretCommitment = keccak256("alice-shared-secret-commitment-v2");
    next.resolverOperator = makeAddr("newResolverOperator");
    bytes memory handover = _handover("handover-v2");

    vm.expectEmit(address(metadataRegistry));
    emit AccountMetadataRegistry.ResolverSharedSecretSealed(userAddr, next.resolverOperator, handover);
    vm.prank(userAddr);
    metadataRegistry.setUserRecord(userAddr, next, handover);

    _assertStored(userAddr, next);
  }

  function test_revertsOnZeroSharedSecretCommitment() public {
    AccountMetadataRegistry.UserRecord memory next = _recordFixture();
    next.sharedSecretCommitment = bytes32(0);
    vm.expectRevert(Errors.AccountMetadataRegistry__ZeroSharedSecretCommitment.selector);
    vm.prank(userAddr);
    metadataRegistry.setUserRecord(userAddr, next, "");
  }
}

contract RecordUpdatesTest is UserRecordsTestBase {
  function setUp() public override {
    super.setUp();
    _setUserRecord(userAddr, _recordFixture());
  }

  function test_updateL2Address_byUser() public {
    bytes32 newL2 = keccak256("alice-l2-v2");
    AccountMetadataRegistry.UserRecord memory expected = metadataRegistry.getUserRecord(userAddr);
    expected.l2Address = newL2;
    expected.rollupVersion = ROLLUP_VERSION + 1;

    vm.expectEmit(address(metadataRegistry));
    emit AccountMetadataRegistry.UserRecordUpdated(userAddr, expected);
    vm.prank(userAddr);
    metadataRegistry.updateL2Address(userAddr, newL2, ROLLUP_VERSION + 1);

    _assertStored(userAddr, expected);
  }

  function test_updateL2Address_byController() public {
    vm.prank(registrationControllerAddr);
    metadataRegistry.updateL2Address(userAddr, keccak256("x"), 1);
    assertEq(metadataRegistry.getUserRecord(userAddr).rollupVersion, 1);
  }

  function test_updateL2Address_revertsForStranger() public {
    vm.expectRevert(abi.encodeWithSelector(Errors.AccountMetadataRegistry__Unauthorized.selector, userAddr2, userAddr));
    vm.prank(userAddr2);
    metadataRegistry.updateL2Address(userAddr, keccak256("x"), 1);
  }

  function test_updateL2Address_revertsWithoutRecord() public {
    vm.expectRevert(abi.encodeWithSelector(Errors.AccountMetadataRegistry__UserRecordNotFound.selector, userAddr2));
    vm.prank(userAddr2);
    metadataRegistry.updateL2Address(userAddr2, keccak256("x"), 1);
  }

  function test_updateResolution_byUserMovesToANewOperatorAndSharedSecret() public {
    address next = makeAddr("newResolverOperator");
    bytes32 sharedSecretCommitment = keccak256("alice-shared-secret-commitment-v2");
    bytes memory handover = _handover("handover-v2");
    AccountMetadataRegistry.UserRecord memory expected = metadataRegistry.getUserRecord(userAddr);
    expected.resolverOperator = next;
    expected.sharedSecretCommitment = sharedSecretCommitment;

    vm.expectEmit(address(metadataRegistry));
    emit AccountMetadataRegistry.UserRecordUpdated(userAddr, expected);
    vm.expectEmit(address(metadataRegistry));
    emit AccountMetadataRegistry.ResolverSharedSecretSealed(userAddr, next, handover);
    vm.prank(userAddr);
    metadataRegistry.updateResolution(userAddr, next, sharedSecretCommitment, handover);

    _assertStored(userAddr, expected);
  }

  function test_updateResolution_byController() public {
    vm.prank(registrationControllerAddr);
    metadataRegistry.updateResolution(userAddr, resolverOperatorAddr, keccak256("x"), _handover());
    assertEq(metadataRegistry.getUserRecord(userAddr).sharedSecretCommitment, keccak256("x"));
  }

  function test_updateResolution_requiresAHandover() public {
    _expectHandoverLength(HANDOVER_BYTES, 0);
    vm.prank(userAddr);
    metadataRegistry.updateResolution(userAddr, makeAddr("newResolverOperator"), keccak256("x"), "");
  }

  function test_updateResolution_requiresTheExactHandoverLength() public {
    bytes32[2] memory commitments = [keccak256("x"), USER_SHARED_SECRET_COMMITMENT];
    for (uint256 i = 0; i < commitments.length; i++) {
      _expectHandoverLength(HANDOVER_BYTES, HANDOVER_BYTES - 1);
      vm.prank(userAddr);
      metadataRegistry.updateResolution(userAddr, resolverOperatorAddr, commitments[i], new bytes(HANDOVER_BYTES - 1));
    }
  }

  function test_updateResolution_reSealsTheSameSharedSecret() public {
    bytes memory handover = _handover("handover-v2");

    vm.expectEmit(address(metadataRegistry));
    emit AccountMetadataRegistry.ResolverSharedSecretSealed(userAddr, resolverOperatorAddr, handover);
    vm.prank(userAddr);
    metadataRegistry.updateResolution(userAddr, resolverOperatorAddr, USER_SHARED_SECRET_COMMITMENT, handover);

    _assertStored(userAddr, _recordFixture());
  }

  function test_updateResolution_revertsOnZeroSharedSecretCommitment() public {
    vm.expectRevert(Errors.AccountMetadataRegistry__ZeroSharedSecretCommitment.selector);
    vm.prank(userAddr);
    metadataRegistry.updateResolution(userAddr, makeAddr("newResolverOperator"), bytes32(0), _handover());
  }

  function test_updateResolution_revertsForStranger() public {
    vm.expectRevert(abi.encodeWithSelector(Errors.AccountMetadataRegistry__Unauthorized.selector, userAddr2, userAddr));
    vm.prank(userAddr2);
    metadataRegistry.updateResolution(userAddr, makeAddr("x"), keccak256("x"), _handover());
  }

  function test_updateResolution_revertsWithoutRecord() public {
    vm.expectRevert(abi.encodeWithSelector(Errors.AccountMetadataRegistry__UserRecordNotFound.selector, userAddr2));
    vm.prank(userAddr2);
    metadataRegistry.updateResolution(userAddr2, makeAddr("x"), keccak256("x"), _handover());
  }
}
