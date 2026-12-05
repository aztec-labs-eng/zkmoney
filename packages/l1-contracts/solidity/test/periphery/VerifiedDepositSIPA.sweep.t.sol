// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {Vm} from "forge-std/Vm.sol";
import {OxidePortal} from "@core/OxidePortal.sol";
import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {AuthorizationLib} from "@core/lib/AuthorizationLib.sol";
import {Errors as CoreErrors} from "@core/lib/Errors.sol";
import {MessageRootLib} from "@core/lib/MessageRootLib.sol";
import {IVerifier} from "@aztec/core/interfaces/IVerifier.sol";
import {Errors as AztecErrors} from "@aztec/core/libraries/Errors.sol";
import {IHaveVersion, IRegistry} from "@aztec/governance/interfaces/IRegistry.sol";
import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {Errors} from "@periphery/Errors.sol";
import {DepositSIPAFactory} from "@periphery/DepositSIPAFactory.sol";
import {ForwardingTable} from "@periphery/ForwardingTable.sol";
import {OxideAccount} from "@periphery/OxideAccount.sol";
import {OxideAccountFactory} from "@periphery/OxideAccountFactory.sol";
import {RecoveryCommitmentLib} from "@periphery/RecoveryCommitmentLib.sol";
import {SIPABase} from "@periphery/SIPABase.sol";
import {VerifiedDepositSIPAFactory} from "@periphery/VerifiedDepositSIPAFactory.sol";
import {IForwardingTable} from "@periphery/interfaces/IForwardingTable.sol";
import {OxidePortalBase} from "@test/core/OxidePortalBase.t.sol";
import {AccountSignatures} from "@test/helpers/AccountSignatures.sol";
import {ForwardingTableFixture} from "@test/helpers/ForwardingTableFixture.sol";
import {OutTree} from "@test/helpers/OutTree.sol";

// The portal sits at the address, rollup version and DepositAuth of Oxide's authorization vector, so the vector's
// leaf authorizes a SIPA placed at the vector's depositor. The table lists the deposit and verified factories on the
// portal's one row.
contract VerifiedDepositSIPASweepTest is OxidePortalBase {
  struct Vector {
    address depositor;
    bytes32 recipient;
    uint256 maxAmount;
    uint256 deadline;
    bytes32 depositAuth;
    address portal;
    uint256 chainId;
    uint256 rollupVersion;
    bytes32 leaf;
  }

  uint128 internal constant SWEEP_TIP = 1 ether;
  uint128 internal constant BENEFICIARY_FEE = 0.5 ether;
  uint256 internal constant CHARGES = SWEEP_TIP + BENEFICIARY_FEE;
  bytes32 internal constant SALT = keccak256("shared-secret-salt");

  Vector internal vector;
  VerifiedDepositSIPAFactory internal factory;
  OxideAccount internal recoveryAccount;
  uint256 internal recoveryKey;
  address internal executor = makeAddr("operationExecutor");
  uint256 internal epoch;

  function setUp() public override {
    super.setUp();
    _readVector();
    vm.chainId(vector.chainId);
    registry.setRollup(vector.rollupVersion, IHaveVersion(address(rollup)));
    vm.etch(vector.portal, address(_newPortal()).code);

    ForwardingTable table = ForwardingTableFixture.deployWithoutRows(vector.rollupVersion, TABLE_BENEFICIARY);
    factory = new VerifiedDepositSIPAFactory(table);
    IForwardingTable.FactoryFees[] memory fees = new IForwardingTable.FactoryFees[](2);
    fees[0] = IForwardingTable.FactoryFees({
      sipaFactory: address(new DepositSIPAFactory(table)), beneficiaryFee: BENEFICIARY_FEE, sweepTip: SWEEP_TIP
    });
    fees[1] = IForwardingTable.FactoryFees({
      sipaFactory: address(factory), beneficiaryFee: BENEFICIARY_FEE, sweepTip: SWEEP_TIP
    });
    ForwardingTableFixture.listAndHandOver(table, IOxidePortal(vector.portal), fees, OWNER);

    address bootstrap;
    (bootstrap, recoveryKey) = makeAddrAndKey("bootstrap");
    recoveryAccount = OxideAccount(payable(new OxideAccountFactory().deploy(bootstrap)));
  }

  function test_aValidSweepPaysTheTipAndTheFeeAndDepositsTheRest() external {
    SIPABase sipa = _vectorSIPA();
    uint256 funded = TX_AMOUNT_CAP + 100 ether;
    underlying.mint(address(sipa), funded);

    vm.recordLogs();
    sipa.sweep(address(underlying), executor, _intent(vector.recipient), _vectorProofs());

    uint256 bridged = funded - CHARGES;
    assertEq(underlying.balanceOf(executor), SWEEP_TIP, "the operation executor gets the tip");
    assertEq(underlying.balanceOf(TABLE_BENEFICIARY), BENEFICIARY_FEE, "the table's beneficiary gets the fee");
    assertEq(underlying.balanceOf(vector.portal), bridged);
    assertEq(underlying.balanceOf(address(sipa)), 0);
    assertEq(_depositedTo(vector.recipient, vm.getRecordedLogs()), bridged, "the parts credit the recipient");
  }

  function test_deployAndSweepDeploysTheCloneAndSweepsIt() external {
    bytes32 recipient = keccak256("recipient");
    address sipa = _predict(recipient);
    underlying.mint(sipa, 100 ether);

    factory.deployAndSweep(
      _recoveryCommitment(), address(underlying), executor, _intent(recipient), _proofs(sipa, recipient)
    );

    assertTrue(factory.isSIPA(sipa));
    assertEq(underlying.balanceOf(executor), SWEEP_TIP);
    assertEq(underlying.balanceOf(vector.portal), 100 ether - CHARGES);
  }

  function test_deployAndSweepSweepsACloneThatAnotherCallerDeployed() external {
    bytes32 recipient = keccak256("recipient");
    address sipa = _predict(recipient);
    underlying.mint(sipa, 100 ether);
    vm.prank(makeAddr("anyone"));
    factory.deploySIPA(keccak256(_intent(recipient)), _recoveryCommitment(), true);

    factory.deployAndSweep(
      _recoveryCommitment(), address(underlying), executor, _intent(recipient), _proofs(sipa, recipient)
    );

    assertEq(underlying.balanceOf(vector.portal), 100 ether - CHARGES);
  }

  function test_theSecondOfTwoRacingDeployAndSweepsFindsTheSIPAEmpty() external {
    bytes32 recipient = keccak256("recipient");
    address sipa = _predict(recipient);
    underlying.mint(sipa, 100 ether);
    bytes memory proofs = _proofs(sipa, recipient);
    factory.deployAndSweep(_recoveryCommitment(), address(underlying), executor, _intent(recipient), proofs);

    address other = makeAddr("otherExecutor");
    vm.expectRevert(Errors.SIPA__EmptyBalance.selector);
    factory.deployAndSweep(_recoveryCommitment(), address(underlying), other, _intent(recipient), proofs);

    assertEq(underlying.balanceOf(other), 0);
  }

  function test_anAuthorizationForAnotherRecipientReverts() external {
    SIPABase sipa = _vectorSIPA();
    underlying.mint(address(sipa), 100 ether);
    bytes memory proofs = _proofs(address(sipa), keccak256("another recipient"));

    vm.expectPartialRevert(AztecErrors.MerkleLib__InvalidRoot.selector);
    sipa.sweep(address(underlying), executor, _intent(vector.recipient), proofs);
  }

  function test_aSweepToAnotherRecipientReverts() external {
    SIPABase sipa = _vectorSIPA();
    underlying.mint(address(sipa), 100 ether);
    bytes32 another = keccak256("another recipient");
    bytes memory proofs = _proofs(address(sipa), another);

    vm.expectRevert(Errors.SIPA__IntentDataMismatch.selector);
    sipa.sweep(address(underlying), executor, _intent(another), proofs);
  }

  function test_anotherSIPAsAuthorizationReverts() external {
    SIPABase sipa = _vectorSIPA();
    underlying.mint(address(sipa), 100 ether);
    bytes32 otherRecovery = RecoveryCommitmentLib.deriveRecoveryCommitment(keccak256("other"), address(recoveryAccount));
    address other = factory.predictSIPA(keccak256(_intent(vector.recipient)), otherRecovery, true);
    bytes memory proofs = _proofs(other, vector.recipient);

    vm.expectPartialRevert(AztecErrors.MerkleLib__InvalidRoot.selector);
    sipa.sweep(address(underlying), executor, _intent(vector.recipient), proofs);
  }

  function test_aBalanceAboveTheCapRevertsAndIsRecovered() external {
    SIPABase sipa = _vectorSIPA();
    uint256 funded = vector.maxAmount + CHARGES + 1;
    underlying.mint(address(sipa), funded);
    bytes memory proofs = _vectorProofs();

    vm.expectRevert(CoreErrors.OxidePortal__AmountAboveAuthorizedCap.selector);
    sipa.sweep(address(underlying), executor, _intent(vector.recipient), proofs);

    _assertRecovers(sipa, funded);
  }

  function test_aBalanceAboveTheLargestAuthorizedDepositRevertsUnderAHigherCapAndIsRecovered() external {
    bytes32 recipient = keccak256("recipient");
    uint256 largest = OxidePortal(vector.portal).MAX_PARTS() * TX_AMOUNT_CAP;
    SIPABase sipa = SIPABase(factory.deploySIPA(keccak256(_intent(recipient)), _recoveryCommitment(), true));
    uint256 funded = largest + CHARGES + 1;
    underlying.mint(address(sipa), funded);
    bytes memory proofs = _proofs(address(sipa), recipient, largest + 1);

    vm.expectRevert(CoreErrors.OxidePortal__AmountTooLarge.selector);
    sipa.sweep(address(underlying), executor, _intent(recipient), proofs);

    _assertRecovers(sipa, funded);
  }

  function test_aDustSweepThenAFullSweepPassUnderOneAuthorization() external {
    SIPABase sipa = _vectorSIPA();
    bytes memory proofs = _vectorProofs();
    underlying.mint(address(sipa), CHARGES + 1);
    sipa.sweep(address(underlying), executor, _intent(vector.recipient), proofs);

    underlying.mint(address(sipa), 100 ether);
    sipa.sweep(address(underlying), executor, _intent(vector.recipient), proofs);

    assertEq(underlying.balanceOf(vector.portal), 1 + 100 ether - CHARGES);
    assertEq(underlying.balanceOf(executor), 2 * SWEEP_TIP);
  }

  function test_aCloneThatIsNotResweepableReverts() external {
    bytes32 recipient = keccak256("recipient");
    SIPABase sipa = SIPABase(factory.deploySIPA(keccak256(_intent(recipient)), _recoveryCommitment(), false));
    underlying.mint(address(sipa), 100 ether);
    bytes memory proofs = _proofs(address(sipa), recipient);

    vm.expectRevert(Errors.VerifiedDepositSIPA__NotResweepable.selector);
    sipa.sweep(address(underlying), executor, _intent(recipient), proofs);
  }

  function test_anExpiredAuthorizationRevertsAndTheUndeployedCloneIsRecovered() external {
    bytes32 recipient = keccak256("recipient");
    address sipa = _predict(recipient);
    underlying.mint(sipa, 100 ether);
    bytes memory proofs = _proofs(sipa, recipient);
    vm.warp(vector.deadline + 1);

    vm.expectRevert(CoreErrors.OxidePortal__AuthorizationExpired.selector);
    factory.deployAndSweep(_recoveryCommitment(), address(underlying), executor, _intent(recipient), proofs);

    assertEq(sipa.code.length, 0, "the reverted sweep leaves no clone");
    vm.prank(makeAddr("anyone"));
    factory.deploySIPA(keccak256(_intent(recipient)), _recoveryCommitment(), true);
    _assertRecovers(SIPABase(sipa), 100 ether);
  }

  function _readVector() internal {
    string memory json = vm.readFile("../../../vendor/oxide/l1-contracts/test/fixtures/authorization_vector.json");
    vector = Vector({
      depositor: vm.parseJsonAddress(json, ".depositor"),
      recipient: vm.parseJsonBytes32(json, ".recipientCommitment"),
      maxAmount: vm.parseJsonUint(json, ".maxAmount"),
      deadline: vm.parseJsonUint(json, ".deadline"),
      depositAuth: vm.parseJsonBytes32(json, ".depositAuth"),
      portal: vm.parseJsonAddress(json, ".portal"),
      chainId: vm.parseJsonUint(json, ".chainId"),
      rollupVersion: vm.parseJsonUint(json, ".rollupVersion"),
      leaf: vm.parseJsonBytes32(json, ".leaf")
    });
  }

  function _newPortal() internal returns (OxidePortal) {
    return new OxidePortal(
      teeRegistry,
      IERC20(address(underlying)),
      IRegistry(address(registry)),
      vector.rollupVersion,
      OxidePortal.RefundVerifiers({
        frozenNotes: IVerifier(address(frozenNotesRefundVerifier)),
        frozenDeposits: IVerifier(address(frozenDepositsRefundVerifier)),
        unprocessedDeposit: IVerifier(address(unprocessedDepositRefundVerifier))
      }),
      TX_AMOUNT_CAP,
      RATE,
      GLOBAL_LIMIT,
      vector.depositAuth
    );
  }

  function _recoveryCommitment() internal view returns (bytes32) {
    return RecoveryCommitmentLib.deriveRecoveryCommitment(SALT, address(recoveryAccount));
  }

  function _intent(bytes32 recipient) internal pure returns (bytes memory) {
    return abi.encode(recipient);
  }

  function _predict(bytes32 recipient) internal view returns (address) {
    return factory.predictSIPA(keccak256(_intent(recipient)), _recoveryCommitment(), true);
  }

  // A clone whose intent names the vector's recipient, placed at the vector's depositor.
  function _vectorSIPA() internal returns (SIPABase) {
    address clone = factory.deploySIPA(keccak256(_intent(vector.recipient)), _recoveryCommitment(), true);
    vm.etch(vector.depositor, clone.code);
    return SIPABase(vector.depositor);
  }

  function _vectorProofs() internal returns (bytes memory) {
    return _proofsForLeaf(vector.leaf, vector.maxAmount);
  }

  function _proofs(address depositor, bytes32 recipient) internal returns (bytes memory) {
    return _proofs(depositor, recipient, vector.maxAmount);
  }

  function _proofs(address depositor, bytes32 recipient, uint256 maxAmount) internal returns (bytes memory) {
    return _proofsForLeaf(
      AuthorizationLib.leaf(
        vector.depositAuth, vector.rollupVersion, vector.portal, depositor, recipient, maxAmount, vector.deadline
      ),
      maxAmount
    );
  }

  // An authorization in a proven epoch of one checkpoint, presented with an Outbox witness.
  function _proofsForLeaf(bytes32 leaf, uint256 maxAmount) internal returns (bytes memory) {
    bytes32[] memory leaves = new bytes32[](1);
    leaves[0] = leaf;
    MessageRootLib.Witness memory witness;
    witness.fromOutbox = true;
    witness.epoch = ++epoch;
    witness.numCheckpointsInEpoch = 1;
    witness.path = OutTree.epochPath(leaves, 0);
    outbox.setRoot(witness.epoch, 1, OutTree.epochRoot(leaves));
    return abi.encode(maxAmount, vector.deadline, witness);
  }

  function _depositedTo(bytes32 recipient, Vm.Log[] memory logs) internal view returns (uint256 total) {
    for (uint256 i = 0; i < logs.length; i++) {
      Vm.Log memory log = logs[i];
      if (log.emitter == vector.portal && log.topics[0] == Deposit.selector && log.topics[1] == recipient) {
        (uint256 amount,,) = abi.decode(log.data, (uint256, bytes32, uint256));
        total += amount;
      }
    }
  }

  function _assertRecovers(SIPABase sipa, uint256 amount) internal {
    address target = makeAddr("recoveryTarget");
    bytes32 nonce = keccak256("nonce");
    bytes32 digest = keccak256(abi.encode(address(sipa), block.chainid, target, address(underlying), nonce));
    bytes memory signature =
      AccountSignatures.k1(recoveryKey, AccountSignatures.personalSignDigest(address(recoveryAccount), digest));

    sipa.recoverERC20(SALT, address(recoveryAccount), signature, target, address(underlying), nonce);

    assertEq(underlying.balanceOf(target), amount);
  }
}
