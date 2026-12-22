// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;
import {AccountMetadataRegistry} from "@periphery/AccountMetadataRegistry.sol";
import {RegistriesTestBase} from "@test/periphery/registries/RegistriesTestBase.sol";
import {Errors} from "@periphery/Errors.sol";

contract ResolverOperatorsTest is RegistriesTestBase {
  function test_storesEntryKeyedBySender() public {
    _registerDefaultResolverOperator();

    AccountMetadataRegistry.ResolverOperator memory stored = metadataRegistry.getResolverOperator(resolverOperatorAddr);
    assertEq(stored.url, RESOLVER_OPERATOR_URL);
    assertEq(stored.oxidePortal, address(forwardingTable));
    assertEq(stored.publicKeyHash, sha256(_publicKey()));
    assertEq(stored.l2Address, RESOLVER_OPERATOR_L2_ADDRESS);

    address other = makeAddr("other");
    vm.expectRevert(abi.encodeWithSelector(Errors.AccountMetadataRegistry__ResolverOperatorNotFound.selector, other));
    metadataRegistry.getResolverOperator(other);
  }

  function test_emitsTheEntryAndThePublicKey() public {
    AccountMetadataRegistry.ResolverOperator memory entry = _resolverOperatorFixture();
    vm.expectEmit(address(metadataRegistry));
    emit AccountMetadataRegistry.ResolverOperatorUpdated(resolverOperatorAddr, entry, _publicKey());
    vm.prank(resolverOperatorAddr);
    metadataRegistry.setResolverOperator(entry, _publicKey());
  }

  function test_twoSendersDoNotCollide() public {
    _registerDefaultResolverOperator();

    address second = makeAddr("secondResolverOperator");
    AccountMetadataRegistry.ResolverOperator memory entry = _resolverOperatorFixture();
    entry.url = "https://second.example.com";
    vm.prank(second);
    metadataRegistry.setResolverOperator(entry, _publicKey());

    assertEq(metadataRegistry.getResolverOperator(resolverOperatorAddr).url, RESOLVER_OPERATOR_URL);
    assertEq(metadataRegistry.getResolverOperator(second).url, "https://second.example.com");
  }

  function test_replacesAllFields() public {
    _registerDefaultResolverOperator();

    bytes memory key = _publicKey("public-key-2");
    AccountMetadataRegistry.ResolverOperator memory updated = _resolverOperatorFixture();
    updated.url = "https://new.example.com";
    updated.l2Address = keccak256("resolverOperator-l2-address-2");
    updated.oxidePortal = makeAddr("nextForwardingTable");
    updated.publicKeyHash = sha256(key);

    vm.expectEmit(address(metadataRegistry));
    emit AccountMetadataRegistry.ResolverOperatorUpdated(resolverOperatorAddr, updated, key);
    vm.prank(resolverOperatorAddr);
    metadataRegistry.setResolverOperator(updated, key);

    AccountMetadataRegistry.ResolverOperator memory stored = metadataRegistry.getResolverOperator(resolverOperatorAddr);
    assertEq(stored.url, updated.url);
    assertEq(stored.l2Address, updated.l2Address);
    assertEq(stored.oxidePortal, updated.oxidePortal);
    assertEq(stored.publicKeyHash, updated.publicKeyHash);
  }

  function test_revertsOnEmptyURL() public {
    AccountMetadataRegistry.ResolverOperator memory entry = _resolverOperatorFixture();
    entry.url = "";
    vm.prank(resolverOperatorAddr);
    vm.expectRevert(Errors.AccountMetadataRegistry__EmptyResolverOperatorURL.selector);
    metadataRegistry.setResolverOperator(entry, _publicKey());
  }

  function test_revertsOnEmptyOxidePortal() public {
    AccountMetadataRegistry.ResolverOperator memory entry = _resolverOperatorFixture();
    entry.oxidePortal = address(0);
    vm.prank(resolverOperatorAddr);
    vm.expectRevert(Errors.AccountMetadataRegistry__EmptyOxidePortal.selector);
    metadataRegistry.setResolverOperator(entry, _publicKey());
  }

  function test_revertsOnEmptyL2Address() public {
    AccountMetadataRegistry.ResolverOperator memory entry = _resolverOperatorFixture();
    entry.l2Address = bytes32(0);
    vm.prank(resolverOperatorAddr);
    vm.expectRevert(Errors.AccountMetadataRegistry__EmptyResolverOperatorL2Address.selector);
    metadataRegistry.setResolverOperator(entry, _publicKey());
  }

  function testFuzz_revertsOnAPublicKeyOfAnotherLength(uint256 length) public {
    length = bound(length, 0, 2 * PUBLIC_KEY_BYTES);
    vm.assume(length != PUBLIC_KEY_BYTES);
    bytes memory key = new bytes(length);
    AccountMetadataRegistry.ResolverOperator memory entry = _resolverOperatorFixture();
    entry.publicKeyHash = sha256(key);
    vm.prank(resolverOperatorAddr);
    vm.expectRevert(
      abi.encodeWithSelector(Errors.AccountMetadataRegistry__InvalidPublicKeyLength.selector, PUBLIC_KEY_BYTES, length)
    );
    metadataRegistry.setResolverOperator(entry, key);
  }

  function test_revertsWhenTheHashIsNotTheKeys() public {
    bytes memory key = _publicKey("public-key-2");
    AccountMetadataRegistry.ResolverOperator memory entry = _resolverOperatorFixture();
    bytes memory expectedError = abi.encodeWithSelector(
      Errors.AccountMetadataRegistry__PublicKeyHashMismatch.selector, sha256(key), entry.publicKeyHash
    );
    vm.prank(resolverOperatorAddr);
    vm.expectRevert(expectedError);
    metadataRegistry.setResolverOperator(entry, key);
  }
}
