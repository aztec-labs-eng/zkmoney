// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {RegistrationTestBase} from "@test/periphery/registration/RegistrationTestBase.sol";
import {LinkSIPA} from "@periphery/LinkSIPA.sol";
import {LinkSIPAFactory} from "@periphery/LinkSIPAFactory.sol";
import {SIPABase} from "@periphery/SIPABase.sol";
import {DomainAuth} from "@periphery/interfaces/INameRegistry.sol";
import {SignedTerms} from "@periphery/interfaces/IRegistrationController.sol";
import {REGISTRATION_SWEEP_TIP} from "@test/helpers/ForwardingTableFixture.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {AccountSignatures} from "@test/helpers/AccountSignatures.sol";

contract LinkSIPATest is RegistrationTestBase {
  uint256 internal constant LINK_AMOUNT = 10 ether;
  uint256 internal constant CLAIM_TIP = 0.2 ether;

  LinkSIPAFactory internal linkFactory;
  address internal funder = makeAddr("funder");
  address internal linkKey;
  uint256 internal linkKeyPk;
  uint64 internal expiry;

  function setUp() public override {
    super.setUp();
    linkFactory = new LinkSIPAFactory();
    (linkKey, linkKeyPk) = makeAddrAndKey("linkKey");
    expiry = uint64(block.timestamp + 30 days);
  }

  function _linkArgs() internal view returns (LinkSIPA.Args memory) {
    return LinkSIPA.Args({linkKey: linkKey, funder: funder, expiry: expiry});
  }

  function _fundedLink() internal returns (address link) {
    link = linkFactory.predictLinkSIPA(_linkArgs());
    underlying.mint(link, LINK_AMOUNT);
  }

  function _transferClaim(address target) internal view returns (LinkSIPA.Claim memory) {
    return LinkSIPA.Claim({
      token: address(underlying),
      action: LinkSIPA.Action.Transfer,
      target: target,
      recipientCommitment: bytes32(0),
      relayerTip: CLAIM_TIP
    });
  }

  function _sign(uint256 pk, address link, LinkSIPA.Claim memory linkClaim) internal view returns (bytes memory) {
    bytes32 digest = keccak256(abi.encode(link, block.chainid, linkClaim));
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, MessageHashUtils.toEthSignedMessageHash(digest));
    return abi.encodePacked(r, s, v);
  }

  function _claim(address link, LinkSIPA.Claim memory linkClaim) internal {
    bytes memory signature = _sign(linkKeyPk, link, linkClaim);
    vm.prank(relayer);
    linkFactory.deployAndClaim(_linkArgs(), linkClaim, signature);
  }

  function test_newUserClaimPaysTheirRegistrationSIPAAndRegistersOnReducedTerms() external {
    address link = _fundedLink();
    bytes memory registrationData = _registrationDataFor(REGISTRATION_SWEEP_TIP, NAME_HASH, defaultOwner);
    address registrationSipa = _predictRegistrationSIPA(registrationData);

    _claim(link, _transferClaim(registrationSipa));

    assertEq(underlying.balanceOf(link), 0);
    assertEq(underlying.balanceOf(relayer), CLAIM_TIP);
    assertEq(underlying.balanceOf(registrationSipa), LINK_AMOUNT - CLAIM_TIP);
    assertEq(nameRegistry.ownerOf(NAME_HASH), address(0));

    SIPABase sipa = _deployRegistrationSIPA(registrationData);
    assertEq(address(sipa), registrationSipa);
    bytes memory consent = _consentSig(bootstrapKey, registrationData);
    DomainAuth memory auth = _domainAuth(NAME_HASH, defaultOwner, nextNonce++, block.timestamp + 1 days);
    SignedTerms memory terms =
      _signedTerms(NAME_HASH, defaultOwner, REGISTRATION_SWEEP_TIP, 0, nextNonce++, block.timestamp + 1 days);
    uint256 portalBefore = underlying.balanceOf(address(portal));
    _sweepRegistration(sipa, registrationData, consent, auth, terms);

    assertEq(nameRegistry.ownerOf(NAME_HASH), defaultOwner);
    assertEq(underlying.balanceOf(address(portal)) - portalBefore, LINK_AMOUNT - CLAIM_TIP - REGISTRATION_SWEEP_TIP);
    assertEq(underlying.balanceOf(relayer), CLAIM_TIP + REGISTRATION_SWEEP_TIP);
    assertEq(underlying.balanceOf(TABLE_BENEFICIARY), 0);
  }

  function test_existingUserClaimDepositsToThePortal() external {
    address link = _fundedLink();
    LinkSIPA.Claim memory linkClaim = LinkSIPA.Claim({
      token: address(underlying),
      action: LinkSIPA.Action.PortalDeposit,
      target: address(portal),
      recipientCommitment: RECIPIENT_COMMITMENT,
      relayerTip: CLAIM_TIP
    });
    uint256 portalBefore = underlying.balanceOf(address(portal));

    vm.expectEmit(true, true, false, true, link);
    emit LinkSIPA.Claimed(
      address(underlying),
      LinkSIPA.Action.PortalDeposit,
      address(portal),
      RECIPIENT_COMMITMENT,
      LINK_AMOUNT - CLAIM_TIP,
      CLAIM_TIP
    );
    _claim(link, linkClaim);

    assertEq(underlying.balanceOf(address(portal)) - portalBefore, LINK_AMOUNT - CLAIM_TIP);
    assertEq(underlying.balanceOf(relayer), CLAIM_TIP);
    assertEq(underlying.balanceOf(link), 0);
  }

  function test_claimWithoutTipSendsTheWholeBalance() external {
    address link = _fundedLink();
    address target = makeAddr("target");
    LinkSIPA.Claim memory linkClaim = _transferClaim(target);
    linkClaim.relayerTip = 0;

    _claim(link, linkClaim);

    assertEq(underlying.balanceOf(target), LINK_AMOUNT);
    assertEq(underlying.balanceOf(relayer), 0);
  }

  function test_claimSignedByAnotherKeyReverts() external {
    address link = _fundedLink();
    LinkSIPA.Claim memory linkClaim = _transferClaim(makeAddr("target"));
    (, uint256 attackerPk) = makeAddrAndKey("attacker");
    bytes memory signature = _sign(attackerPk, link, linkClaim);

    vm.expectRevert(LinkSIPA.LinkSIPA__InvalidSignature.selector);
    linkFactory.deployAndClaim(_linkArgs(), linkClaim, signature);
  }

  function test_relayerCannotChangeASignedClaim() external {
    address link = _fundedLink();
    LinkSIPA.Claim memory signed = _transferClaim(makeAddr("target"));
    bytes memory signature = _sign(linkKeyPk, link, signed);

    LinkSIPA.Claim memory redirected = _transferClaim(makeAddr("thief"));
    vm.expectRevert(LinkSIPA.LinkSIPA__InvalidSignature.selector);
    linkFactory.deployAndClaim(_linkArgs(), redirected, signature);

    LinkSIPA.Claim memory higherTip = _transferClaim(signed.target);
    higherTip.relayerTip = LINK_AMOUNT - 1;
    vm.expectRevert(LinkSIPA.LinkSIPA__InvalidSignature.selector);
    linkFactory.deployAndClaim(_linkArgs(), higherTip, signature);
  }

  function test_claimSignedForAnotherLinkReverts() external {
    address link = _fundedLink();
    LinkSIPA.Args memory otherArgs = LinkSIPA.Args({linkKey: linkKey, funder: funder, expiry: expiry + 1});
    address otherLink = linkFactory.predictLinkSIPA(otherArgs);
    underlying.mint(otherLink, LINK_AMOUNT);
    LinkSIPA.Claim memory linkClaim = _transferClaim(makeAddr("target"));
    bytes memory signature = _sign(linkKeyPk, link, linkClaim);

    vm.expectRevert(LinkSIPA.LinkSIPA__InvalidSignature.selector);
    linkFactory.deployAndClaim(otherArgs, linkClaim, signature);
  }

  function test_secondClaimReverts() external {
    address link = _fundedLink();
    _claim(link, _transferClaim(makeAddr("first")));
    underlying.mint(link, LINK_AMOUNT);

    LinkSIPA.Claim memory second = _transferClaim(makeAddr("second"));
    bytes memory signature = _sign(linkKeyPk, link, second);
    vm.expectRevert(LinkSIPA.LinkSIPA__AlreadyClaimed.selector);
    linkFactory.deployAndClaim(_linkArgs(), second, signature);
  }

  function test_claimAtExpiryReverts() external {
    address link = _fundedLink();
    LinkSIPA.Claim memory linkClaim = _transferClaim(makeAddr("target"));
    bytes memory signature = _sign(linkKeyPk, link, linkClaim);

    vm.warp(expiry);
    vm.expectRevert(abi.encodeWithSelector(LinkSIPA.LinkSIPA__Expired.selector, expiry));
    linkFactory.deployAndClaim(_linkArgs(), linkClaim, signature);
  }

  function test_claimOfABalanceNotAboveTheTipReverts() external {
    address link = linkFactory.predictLinkSIPA(_linkArgs());
    underlying.mint(link, CLAIM_TIP);
    LinkSIPA.Claim memory linkClaim = _transferClaim(makeAddr("target"));
    bytes memory signature = _sign(linkKeyPk, link, linkClaim);

    vm.expectRevert(abi.encodeWithSelector(LinkSIPA.LinkSIPA__BalanceNotAboveTip.selector, CLAIM_TIP, CLAIM_TIP));
    linkFactory.deployAndClaim(_linkArgs(), linkClaim, signature);
  }

  function test_malformedClaimsRevert() external {
    address link = _fundedLink();

    LinkSIPA.Claim memory zeroTarget = _transferClaim(address(0));
    bytes memory zeroTargetSignature = _sign(linkKeyPk, link, zeroTarget);
    vm.expectRevert(LinkSIPA.LinkSIPA__ZeroTarget.selector);
    linkFactory.deployAndClaim(_linkArgs(), zeroTarget, zeroTargetSignature);

    LinkSIPA.Claim memory strayCommitment = _transferClaim(makeAddr("target"));
    strayCommitment.recipientCommitment = RECIPIENT_COMMITMENT;
    bytes memory strayCommitmentSignature = _sign(linkKeyPk, link, strayCommitment);
    vm.expectRevert(LinkSIPA.LinkSIPA__CommitmentOnTransfer.selector);
    linkFactory.deployAndClaim(_linkArgs(), strayCommitment, strayCommitmentSignature);
  }

  function test_refundBeforeExpiryReverts() external {
    _fundedLink();

    vm.expectRevert(abi.encodeWithSelector(LinkSIPA.LinkSIPA__NotExpired.selector, expiry));
    linkFactory.deployAndRefund(_linkArgs(), address(underlying));
  }

  function test_anyoneRefundsAnUnclaimedLinkToTheFunderAfterExpiry() external {
    address link = _fundedLink();

    vm.warp(expiry);
    vm.prank(makeAddr("anyone"));
    linkFactory.deployAndRefund(_linkArgs(), address(underlying));

    assertEq(underlying.balanceOf(funder), LINK_AMOUNT);
    assertEq(underlying.balanceOf(link), 0);
  }

  function test_funderReclaimsAnExpiredLinkToTheirL2Account() external {
    uint256 funderPk;
    (funder, funderPk) = makeAddrAndKey("funderKey");
    address link = _fundedLink();
    LinkSIPA.Claim memory reclaim = LinkSIPA.Claim({
      token: address(underlying),
      action: LinkSIPA.Action.PortalDeposit,
      target: address(portal),
      recipientCommitment: RECIPIENT_COMMITMENT,
      relayerTip: CLAIM_TIP
    });
    bytes memory signature = _sign(funderPk, link, reclaim);

    vm.expectRevert(abi.encodeWithSelector(LinkSIPA.LinkSIPA__NotExpired.selector, expiry));
    linkFactory.deployAndReclaim(_linkArgs(), reclaim, signature);

    vm.warp(expiry);
    uint256 portalBefore = underlying.balanceOf(address(portal));
    vm.prank(relayer);
    linkFactory.deployAndReclaim(_linkArgs(), reclaim, signature);

    assertEq(underlying.balanceOf(address(portal)) - portalBefore, LINK_AMOUNT - CLAIM_TIP);
    assertEq(underlying.balanceOf(relayer), CLAIM_TIP);
    assertEq(underlying.balanceOf(link), 0);
  }

  function test_contractFunderReclaimsWithItsOwnSignature() external {
    funder = defaultOwner;
    accountFactory.deploy(bootstrap);
    address link = _fundedLink();
    address target = makeAddr("treasury");
    LinkSIPA.Claim memory reclaim = _transferClaim(target);
    bytes32 digest = keccak256(abi.encode(link, block.chainid, reclaim));
    bytes memory signature =
      AccountSignatures.k1(bootstrapKey, AccountSignatures.personalSignDigest(defaultOwner, digest));

    vm.warp(expiry);
    vm.prank(relayer);
    linkFactory.deployAndReclaim(_linkArgs(), reclaim, signature);

    assertEq(underlying.balanceOf(target), LINK_AMOUNT - CLAIM_TIP);
  }

  function test_funderCannotClaimBeforeExpiryAndLinkKeyCannotReclaimAfterIt() external {
    uint256 funderPk;
    (funder, funderPk) = makeAddrAndKey("funderKey");
    address link = _fundedLink();
    LinkSIPA.Claim memory linkClaim = _transferClaim(makeAddr("target"));

    bytes memory funderSignature = _sign(funderPk, link, linkClaim);
    vm.expectRevert(LinkSIPA.LinkSIPA__InvalidSignature.selector);
    linkFactory.deployAndClaim(_linkArgs(), linkClaim, funderSignature);

    bytes memory linkSignature = _sign(linkKeyPk, link, linkClaim);
    vm.warp(expiry);
    vm.expectRevert(LinkSIPA.LinkSIPA__InvalidSignature.selector);
    linkFactory.deployAndReclaim(_linkArgs(), linkClaim, linkSignature);
  }

  function test_fundsSentAfterTheClaimGoBackToTheFunder() external {
    address link = _fundedLink();
    _claim(link, _transferClaim(makeAddr("target")));
    underlying.mint(link, 3 ether);

    LinkSIPA(link).refund(address(underlying));

    assertEq(underlying.balanceOf(funder), 3 ether);
  }

  function test_refundOfAnEmptyLinkReverts() external {
    vm.warp(expiry);
    vm.expectRevert(LinkSIPA.LinkSIPA__EmptyBalance.selector);
    linkFactory.deployAndRefund(_linkArgs(), address(underlying));
  }

  function test_linkCommitsToItsKeyFunderAndExpiry() external {
    address link = linkFactory.deployLinkSIPA(_linkArgs());

    assertEq(link, linkFactory.predictLinkSIPA(_linkArgs()));
    assertEq(linkFactory.deployLinkSIPA(_linkArgs()), link);
    assertEq(LinkSIPA(link).linkKey(), linkKey);
    assertEq(LinkSIPA(link).funder(), funder);
    assertEq(LinkSIPA(link).expiry(), expiry);
    assertFalse(LinkSIPA(link).claimed());
  }

  function test_factoryRefusesAZeroKeyOrFunder() external {
    LinkSIPA.Args memory noKey = LinkSIPA.Args({linkKey: address(0), funder: funder, expiry: expiry});
    vm.expectRevert(LinkSIPAFactory.LinkSIPAFactory__ZeroLinkKey.selector);
    linkFactory.predictLinkSIPA(noKey);

    LinkSIPA.Args memory noFunder = LinkSIPA.Args({linkKey: linkKey, funder: address(0), expiry: expiry});
    vm.expectRevert(LinkSIPAFactory.LinkSIPAFactory__ZeroFunder.selector);
    linkFactory.deployLinkSIPA(noFunder);
  }

  function test_implementationIsNotALink() external {
    LinkSIPA implementation = LinkSIPA(linkFactory.IMPLEMENTATION());

    vm.expectRevert(LinkSIPA.LinkSIPA__NotClone.selector);
    implementation.refund(address(underlying));
  }
}
