// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;
import {Test} from "forge-std/Test.sol";

import {NameRegistry} from "@periphery/NameRegistry.sol";
import {DepositSIPA} from "@periphery/DepositSIPA.sol";
import {RegistrationSIPA} from "@periphery/RegistrationSIPA.sol";
import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {ForwardingTable} from "@periphery/ForwardingTable.sol";
import {INameRegistry} from "@periphery/interfaces/INameRegistry.sol";
import {AccountMetadataRegistry} from "@periphery/AccountMetadataRegistry.sol";
import {DomainAuth} from "@periphery/interfaces/INameRegistry.sol";
import {DepositSIPAFactory} from "@periphery/DepositSIPAFactory.sol";
import {RegistrationSIPAFactory} from "@periphery/RegistrationSIPAFactory.sol";
import {INamePortal} from "@periphery/interfaces/INamePortal.sol";
import {IOxideAccountFactory} from "@periphery/interfaces/IOxideAccountFactory.sol";
import {Resolver} from "@periphery/Resolver.sol";
import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {MockVerifier} from "./mocks/MockVerifier.sol";
import {MockPortal} from "@test/mocks/MockPortal.sol";
import {ForwardingTableFixture} from "@test/helpers/ForwardingTableFixture.sol";
import {SIPAFactories, SIPAFactoriesLib} from "@test/helpers/SIPAFactories.sol";
import {HandoverFixtures} from "@test/helpers/HandoverFixtures.sol";

abstract contract RegistriesTestBase is Test {
  bytes32 internal constant NAME_CLAIM_TYPEHASH =
    keccak256("NameClaim(bytes32 nameHash,address userAddress,uint256 nonce,uint256 deadline)");
  bytes32 internal constant EIP712_DOMAIN_TYPEHASH =
    keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

  bytes4 internal constant ADDR_SELECTOR = 0x3b3b57de;

  uint256 internal constant HANDOVER_BYTES = HandoverFixtures.HANDOVER_BYTES;
  uint256 internal constant PUBLIC_KEY_BYTES = HandoverFixtures.PUBLIC_KEY_BYTES;

  uint256 internal constant ROLLUP_VERSION = 7;

  bytes32 internal constant NAME_HASH = keccak256("namehash(alice.oxide.eth)");
  bytes32 internal constant USER_L2_ADDRESS =
    bytes32(0x0ead00000000000000000000000000000000000000000000000000000000bee0);
  bytes32 internal constant USER_SHARED_SECRET_COMMITMENT = keccak256("alice-shared-secret-commitment");

  bytes32 internal constant NAME_HASH_2 = keccak256("namehash(bob.oxide.eth)");

  bytes32 internal constant RESOLVER_OPERATOR_L2_ADDRESS = keccak256("resolverOperator-l2-address");
  string internal constant RESOLVER_OPERATOR_URL = "https://gateway.example.com/resolve";

  NameRegistry internal nameRegistry;
  AccountMetadataRegistry internal metadataRegistry;
  SIPAFactories internal sipaFactories;
  DepositSIPAFactory internal depositSIPAFactory;
  RegistrationSIPAFactory internal registrationSIPAFactory;
  Resolver internal resolver;
  MockVerifier internal verifier;
  MockPortal internal mockPortal;
  ForwardingTable internal forwardingTable;
  IERC20 internal mockUnderlying;

  address internal registryOwner;
  address internal domainOwner;
  uint256 internal domainOwnerKey;
  address internal resolverOperatorAddr;
  address internal registrationControllerAddr;

  DepositSIPA internal depositSIPAImplementation;
  RegistrationSIPA internal registrationSIPAImplementation;

  address internal userAddr;
  address internal userAddr2;

  uint256 internal nextDomainNonce = 1000;

  function setUp() public virtual {
    vm.warp(1_770_000_000);

    registryOwner = makeAddr("registryOwner");
    (domainOwner, domainOwnerKey) = makeAddrAndKey("domainOwner");
    resolverOperatorAddr = makeAddr("resolverOperator");
    registrationControllerAddr = makeAddr("registrationController");
    userAddr = makeAddr("alice");
    userAddr2 = makeAddr("bob");

    verifier = new MockVerifier();
    mockUnderlying = IERC20(makeAddr("mockUnderlying"));
    mockPortal = new MockPortal(mockUnderlying, ROLLUP_VERSION);
    nameRegistry = new NameRegistry(registryOwner, domainOwner);
    forwardingTable = ForwardingTableFixture.deployWithoutRows(ROLLUP_VERSION, makeAddr("tableBeneficiary"));
    sipaFactories = SIPAFactoriesLib.deploy(
      INameRegistry(address(nameRegistry)),
      IOxideAccountFactory(makeAddr("accountFactory")),
      INamePortal(makeAddr("namePortal")),
      forwardingTable
    );
    depositSIPAFactory = sipaFactories.deposit;
    registrationSIPAFactory = sipaFactories.registration;
    metadataRegistry = new AccountMetadataRegistry(nameRegistry);
    resolver = new Resolver(nameRegistry, depositSIPAFactory, verifier);
    ForwardingTableFixture.listAndHandOver(
      forwardingTable,
      IOxidePortal(address(mockPortal)),
      ForwardingTableFixture.standardFees(sipaFactories),
      registryOwner
    );
    depositSIPAImplementation = DepositSIPA(payable(depositSIPAFactory.IMPLEMENTATION()));
    registrationSIPAImplementation = RegistrationSIPA(registrationSIPAFactory.IMPLEMENTATION());

    vm.startPrank(registryOwner);
    nameRegistry.updateAccountMetadataRegistry(address(metadataRegistry));
    nameRegistry.updateResolver(address(resolver));
    nameRegistry.updateRegistrationController(registrationControllerAddr);
    vm.stopPrank();
  }

  function _nameClaimDigest(bytes32 nameHash, address userAddress, uint256 nonce, uint256 deadline)
    internal
    view
    returns (bytes32)
  {
    bytes32 domainSeparator = keccak256(
      abi.encode(
        EIP712_DOMAIN_TYPEHASH,
        keccak256(bytes("Oxide NameRegistry")),
        keccak256(bytes("1")),
        block.chainid,
        address(nameRegistry)
      )
    );
    bytes32 structHash = keccak256(abi.encode(NAME_CLAIM_TYPEHASH, nameHash, userAddress, nonce, deadline));
    return keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
  }

  function _domainAuthSignedBy(
    uint256 signerKey,
    bytes32 nameHash,
    address userAddress,
    uint256 nonce,
    uint256 deadline
  ) internal view returns (DomainAuth memory) {
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, _nameClaimDigest(nameHash, userAddress, nonce, deadline));
    return DomainAuth({nonce: nonce, deadline: deadline, signature: abi.encodePacked(r, s, v)});
  }

  function _domainAuth(bytes32 nameHash, address userAddress, uint256 nonce, uint256 deadline)
    internal
    view
    returns (DomainAuth memory)
  {
    return _domainAuthSignedBy(domainOwnerKey, nameHash, userAddress, nonce, deadline);
  }

  function _emptyDomainAuth() internal view returns (DomainAuth memory domainAuth) {
    domainAuth.deadline = block.timestamp + 1 days;
  }

  function _recordFixture() internal view returns (AccountMetadataRegistry.UserRecord memory record) {
    record.l2Address = USER_L2_ADDRESS;
    record.rollupVersion = ROLLUP_VERSION;
    record.sharedSecretCommitment = USER_SHARED_SECRET_COMMITMENT;
    record.resolverOperator = resolverOperatorAddr;
  }

  function _recordFixture2() internal view returns (AccountMetadataRegistry.UserRecord memory record) {
    record = _recordFixture();
    record.l2Address = keccak256("bob-l2-address");
    record.sharedSecretCommitment = keccak256("bob-shared-secret-commitment");
  }

  function _handover(string memory tag) internal pure returns (bytes memory) {
    return HandoverFixtures.handover(tag);
  }

  function _handover() internal pure returns (bytes memory) {
    return _handover("handover");
  }

  function _publicKey(string memory tag) internal pure returns (bytes memory) {
    return HandoverFixtures.publicKey(tag);
  }

  function _publicKey() internal pure returns (bytes memory) {
    return _publicKey("public-key");
  }

  function _claimName(bytes32 nameHash, address owner) internal {
    DomainAuth memory domainAuth = _domainAuth(nameHash, owner, nextDomainNonce++, block.timestamp + 1 days);
    vm.prank(registrationControllerAddr);
    nameRegistry.claimName(nameHash, owner, domainAuth);
  }

  function _setUserRecord(address user, AccountMetadataRegistry.UserRecord memory record) internal {
    _setUserRecord(user, record, _handover());
  }

  function _setUserRecord(address user, AccountMetadataRegistry.UserRecord memory record, bytes memory handover)
    internal
  {
    vm.prank(registrationControllerAddr);
    metadataRegistry.setUserRecord(user, record, handover);
  }

  function _registerUser(address account, bytes32 nameHash, AccountMetadataRegistry.UserRecord memory record) internal {
    _claimName(nameHash, account);
    _setUserRecord(account, record);
  }

  function _registerDefaultUser() internal {
    _registerUser(userAddr, NAME_HASH, _recordFixture());
  }

  function _resolverOperatorFixture()
    internal
    view
    returns (AccountMetadataRegistry.ResolverOperator memory resolverOperator)
  {
    resolverOperator.publicKeyHash = sha256(_publicKey());
    resolverOperator.l2Address = RESOLVER_OPERATOR_L2_ADDRESS;
    resolverOperator.url = RESOLVER_OPERATOR_URL;
    resolverOperator.oxidePortal = address(forwardingTable);
  }

  function _registerDefaultResolverOperator() internal {
    AccountMetadataRegistry.ResolverOperator memory entry = _resolverOperatorFixture();
    vm.prank(resolverOperatorAddr);
    metadataRegistry.setResolverOperator(entry, _publicKey());
  }
}
