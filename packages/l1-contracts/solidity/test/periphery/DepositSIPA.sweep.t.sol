// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {TestERC20} from "@aztec/mock/TestERC20.sol";
import {DepositSIPA} from "@periphery/DepositSIPA.sol";
import {DepositSIPAFactory} from "@periphery/DepositSIPAFactory.sol";
import {RegistrationSIPA} from "@periphery/RegistrationSIPA.sol";
import {ForwardingTable} from "@periphery/ForwardingTable.sol";
import {ISIPA} from "@periphery/interfaces/ISIPA.sol";
import {IForwardingTable} from "@periphery/interfaces/IForwardingTable.sol";
import {INameRegistry} from "@periphery/interfaces/INameRegistry.sol";
import {INamePortal} from "@periphery/interfaces/INamePortal.sol";
import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {OxidePortal} from "@core/OxidePortal.sol";

import {OxidePortalBase} from "@test/core/OxidePortalBase.t.sol";
import {Errors} from "@periphery/Errors.sol";
import {ForwardingTableFixture, DEPOSIT_SWEEP_TIP} from "@test/helpers/ForwardingTableFixture.sol";
import {REGISTRATION_SWEEP_TIP} from "@test/helpers/ForwardingTableFixture.sol";

contract DepositSIPASweepTest is OxidePortalBase {
  address internal relayer = makeAddr("relayer");
  bytes32 internal constant RECIPIENT_HASH = keccak256("recipient");
  uint256 internal constant DEPOSIT_AMOUNT = 100 ether;
  uint128 internal constant BENEFICIARY_FEE = 1 ether;
  uint256 internal fee;

  function setUp() public override {
    super.setUp();
    fee = DEPOSIT_SWEEP_TIP;
  }

  function test_sweepPaysTheRelayerTheTipAndBridgesTheRest() external {
    DepositSIPA sipa = _sipa();
    underlying.mint(address(sipa), DEPOSIT_AMOUNT);
    uint256 portalBefore = underlying.balanceOf(address(portal));

    sipa.sweep(address(underlying), relayer, _depositIntent(), "");

    assertEq(underlying.balanceOf(address(portal)) - portalBefore, DEPOSIT_AMOUNT - fee);
    assertEq(underlying.balanceOf(relayer), fee);
    assertEq(underlying.balanceOf(address(sipa)), 0, "the SIPA must keep nothing");
    assertEq(underlying.balanceOf(TABLE_BENEFICIARY), 0, "a zero beneficiary fee pays the beneficiary nothing");
  }

  function test_theCloneReportsItsTableAndTheRowOfAToken() external {
    _switchToNewTableWithDepositFee(1 ether);
    DepositSIPA sipa = _sipa();

    assertEq(address(sipa.FORWARDING_TABLE()), address(forwardingTable));
    (IOxidePortal portal_, uint256 sweepTip, uint256 beneficiaryFee) = ISIPA(address(sipa)).route(address(underlying));
    assertEq(address(portal_), address(portal));
    assertEq(sweepTip, DEPOSIT_SWEEP_TIP);
    assertEq(beneficiaryFee, 1 ether);
  }

  function test_theTipChargedIsTheTipTheCloneReports() external {
    DepositSIPA sipa = _sipa();
    underlying.mint(address(sipa), DEPOSIT_AMOUNT);

    (, uint256 quoted,) = ISIPA(address(sipa)).route(address(underlying));

    sipa.sweep(address(underlying), relayer, _depositIntent(), "");

    assertEq(underlying.balanceOf(relayer), quoted);
  }

  function test_revertsWhenBalanceBelowTip() external {
    DepositSIPA sipa = _sipa();
    underlying.mint(address(sipa), fee - 1);

    vm.expectRevert(abi.encodeWithSelector(Errors.SIPA__SweepBelowCharges.selector, fee - 1, fee));
    sipa.sweep(address(underlying), relayer, _depositIntent(), "");
  }

  function test_revertsWhenBalanceEqualsTip() external {
    DepositSIPA sipa = _sipa();
    underlying.mint(address(sipa), fee);

    vm.expectRevert(abi.encodeWithSelector(Errors.SIPA__SweepBelowCharges.selector, fee, fee));
    sipa.sweep(address(underlying), relayer, _depositIntent(), "");
  }

  function test_aBalanceOneWeiAboveTheTipBridgesOneWei() external {
    DepositSIPA sipa = _sipa();
    underlying.mint(address(sipa), fee + 1);
    uint256 portalBefore = underlying.balanceOf(address(portal));

    sipa.sweep(address(underlying), relayer, _depositIntent(), "");

    assertEq(underlying.balanceOf(address(portal)) - portalBefore, 1);
    assertEq(underlying.balanceOf(relayer), fee);
  }

  function test_theBeneficiaryFeeGoesToTheTableBeneficiary() external {
    _switchToNewTableWithDepositFee(BENEFICIARY_FEE);
    DepositSIPA sipa = _sipa();
    underlying.mint(address(sipa), DEPOSIT_AMOUNT);
    uint256 portalBefore = underlying.balanceOf(address(portal));

    sipa.sweep(address(underlying), relayer, _depositIntent(), "");

    assertEq(underlying.balanceOf(TABLE_BENEFICIARY), BENEFICIARY_FEE, "the beneficiary gets the row's fee");
    assertEq(underlying.balanceOf(relayer), fee, "the relayer gets the row's tip");
    assertEq(underlying.balanceOf(address(portal)) - portalBefore, DEPOSIT_AMOUNT - fee - BENEFICIARY_FEE);
  }

  function test_revertsWhenBalanceDoesNotCoverTheTipAndTheBeneficiaryFee() external {
    _switchToNewTableWithDepositFee(BENEFICIARY_FEE);
    DepositSIPA sipa = _sipa();
    underlying.mint(address(sipa), fee + BENEFICIARY_FEE);

    vm.expectRevert(
      abi.encodeWithSelector(Errors.SIPA__SweepBelowCharges.selector, fee + BENEFICIARY_FEE, fee + BENEFICIARY_FEE)
    );
    sipa.sweep(address(underlying), relayer, _depositIntent(), "");
  }

  function test_anUnlistedTokenRevertsAndStaysForRecovery() external {
    DepositSIPA sipa = _sipa();
    TestERC20 other = new TestERC20("Other", "OTH", address(this));
    other.mint(address(sipa), DEPOSIT_AMOUNT);
    underlying.mint(address(sipa), DEPOSIT_AMOUNT);
    uint256 portalBefore = underlying.balanceOf(address(portal));

    vm.expectRevert(abi.encodeWithSelector(Errors.ForwardingTable__TokenNotListed.selector, address(other)));
    sipa.sweep(address(other), relayer, _depositIntent(), "");

    assertEq(underlying.balanceOf(address(portal)), portalBefore, "nothing bridged");
    assertEq(underlying.balanceOf(address(sipa)), DEPOSIT_AMOUNT, "the underlying is untouched");
    assertEq(other.balanceOf(address(sipa)), DEPOSIT_AMOUNT, "the unlisted token stays for recovery");
  }

  function test_aTokenWithoutADepositRowReverts() external {
    IForwardingTable.FactoryFees[] memory fees = new IForwardingTable.FactoryFees[](1);
    fees[0] =
      IForwardingTable.FactoryFees({sipaFactory: address(registrationSIPAFactory), beneficiaryFee: 0, sweepTip: 1});
    _switchToNewTable();
    _listUnderlying(fees);
    DepositSIPA sipa = _sipa();
    underlying.mint(address(sipa), DEPOSIT_AMOUNT);

    vm.expectRevert(
      abi.encodeWithSelector(
        Errors.ForwardingTable__FactoryNotListed.selector, address(underlying), address(depositSIPAFactory)
      )
    );
    sipa.sweep(address(underlying), relayer, _depositIntent(), "");
  }

  function test_aSIPAReadsOnlyTheFeesOfItsOwnFactory() external {
    DepositSIPA deposit = _sipa();
    ISIPA registration =
      ISIPA(registrationSIPAFactory.deploySIPA(keccak256(_depositIntent()), _recoveryCommitment("recovery"), true));
    (, uint256 depositTip,) = ISIPA(address(deposit)).route(address(underlying));
    (, uint256 registrationTip,) = registration.route(address(underlying));

    assertEq(depositTip, DEPOSIT_SWEEP_TIP, "the deposit SIPA reads the deposit factory's fees");
    assertEq(registrationTip, REGISTRATION_SWEEP_TIP, "the registration SIPA reads the registration factory's fees");
  }

  function test_oneSIPARoutesEachListedTokenToItsOwnPortal() external {
    TestERC20 second = new TestERC20("Second", "SND", address(this));
    OxidePortal secondPortal = _buildPortal(address(second));
    _addDepositRow(address(second), IOxidePortal(address(secondPortal)), 0);
    DepositSIPA sipa = _sipa();
    underlying.mint(address(sipa), DEPOSIT_AMOUNT);
    second.mint(address(sipa), DEPOSIT_AMOUNT);
    uint256 portalBefore = underlying.balanceOf(address(portal));

    sipa.sweep(address(underlying), relayer, _depositIntent(), "");
    sipa.sweep(address(second), relayer, _depositIntent(), "");

    assertEq(underlying.balanceOf(address(portal)) - portalBefore, DEPOSIT_AMOUNT - fee, "the first token");
    assertEq(second.balanceOf(address(secondPortal)), DEPOSIT_AMOUNT - fee, "the second token goes to its portal");
    assertEq(second.balanceOf(address(portal)), 0, "the second token does not reach the first portal");
    assertEq(second.balanceOf(relayer), fee, "the tip is paid in the swept token");
  }

  function test_aZeroTipRowPaysTheRelayerNothing() external {
    _switchToNewTable();
    _listUnderlying(_fees(BENEFICIARY_FEE, 0));
    DepositSIPA sipa = _sipa();
    underlying.mint(address(sipa), DEPOSIT_AMOUNT);
    uint256 portalBefore = underlying.balanceOf(address(portal));

    vm.expectCall(address(underlying), abi.encodeCall(underlying.transfer, (relayer, 0)), 0);
    sipa.sweep(address(underlying), relayer, _depositIntent(), "");

    assertEq(underlying.balanceOf(relayer), 0);
    assertEq(underlying.balanceOf(TABLE_BENEFICIARY), BENEFICIARY_FEE);
    assertEq(underlying.balanceOf(address(portal)) - portalBefore, DEPOSIT_AMOUNT - BENEFICIARY_FEE);
    assertEq(underlying.balanceOf(address(sipa)), 0, "the SIPA must keep nothing");
  }

  function test_aRowWithNoFeeAndNoTipBridgesTheWholeBalance() external {
    _switchToNewTable();
    _listUnderlying(_fees(0, 0));
    DepositSIPA sipa = _sipa();
    underlying.mint(address(sipa), 1);
    uint256 portalBefore = underlying.balanceOf(address(portal));

    sipa.sweep(address(underlying), relayer, _depositIntent(), "");

    assertEq(underlying.balanceOf(address(portal)) - portalBefore, 1);
  }

  function test_deployAndSweepDeploysTheSIPAAndSweepsIt() external {
    address predicted =
      depositSIPAFactory.predictSIPA(keccak256(_depositIntent()), _recoveryCommitment("recovery"), true);
    underlying.mint(predicted, DEPOSIT_AMOUNT);
    uint256 portalBefore = underlying.balanceOf(address(portal));
    assertEq(predicted.code.length, 0);

    address sipa = depositSIPAFactory.deployAndSweep(
      _recoveryCommitment("recovery"), true, address(underlying), relayer, _depositIntent(), ""
    );

    assertEq(sipa, predicted);
    assertTrue(depositSIPAFactory.isSIPA(sipa));
    assertEq(underlying.balanceOf(address(portal)) - portalBefore, DEPOSIT_AMOUNT - fee);
    assertEq(underlying.balanceOf(relayer), fee);
    assertEq(underlying.balanceOf(sipa), 0, "the SIPA must keep nothing");
  }

  function test_deployAndSweepSweepsASIPAThatIsDeployed() external {
    DepositSIPA sipa = _sipa();
    for (uint256 i = 0; i < 2; i++) {
      underlying.mint(address(sipa), DEPOSIT_AMOUNT);
      address swept = depositSIPAFactory.deployAndSweep(
        _recoveryCommitment("recovery"), true, address(underlying), relayer, _depositIntent(), ""
      );
      assertEq(swept, address(sipa));
    }

    assertEq(underlying.balanceOf(relayer), 2 * fee);
    assertEq(underlying.balanceOf(address(sipa)), 0, "the SIPA must keep nothing");
  }

  function test_deployAndSweepNamesTheAddressByItsResweepFlag() external {
    address once = depositSIPAFactory.predictSIPA(keccak256(_depositIntent()), _recoveryCommitment("recovery"), false);
    underlying.mint(once, 2 * DEPOSIT_AMOUNT);

    depositSIPAFactory.deployAndSweep(
      _recoveryCommitment("recovery"), false, address(underlying), relayer, _depositIntent(), ""
    );
    underlying.mint(once, DEPOSIT_AMOUNT);

    vm.expectRevert(Errors.SIPA__AlreadySwept.selector);
    depositSIPAFactory.deployAndSweep(
      _recoveryCommitment("recovery"), false, address(underlying), relayer, _depositIntent(), ""
    );
  }

  function test_aDeployAndSweepThatFailsDeploysNothing() external {
    address predicted =
      depositSIPAFactory.predictSIPA(keccak256(_depositIntent()), _recoveryCommitment("recovery"), true);

    vm.expectRevert(Errors.SIPA__EmptyBalance.selector);
    depositSIPAFactory.deployAndSweep(
      _recoveryCommitment("recovery"), true, address(underlying), relayer, _depositIntent(), ""
    );

    assertEq(predicted.code.length, 0);
  }

  function test_deployAndSweepRefusesARecoveryCommitmentAboveTheL2Field() external {
    bytes32 tooLarge = bytes32(type(uint256).max);
    vm.expectRevert(abi.encodeWithSelector(Errors.SIPAFactoryBase__RecoveryCommitmentTooLarge.selector, tooLarge));
    depositSIPAFactory.deployAndSweep(tooLarge, true, address(underlying), relayer, _depositIntent(), "");
  }

  function test_aRegistrationImplementationRefusesAZeroNameRegistry() external {
    vm.expectRevert(Errors.RegistrationSIPA__ZeroNameRegistry.selector);
    new RegistrationSIPA(accountFactory, INameRegistry(address(0)), namePortal, forwardingTable);
  }

  function test_aRegistrationImplementationRefusesAZeroNamePortal() external {
    vm.expectRevert(Errors.RegistrationSIPA__ZeroNamePortal.selector);
    new RegistrationSIPA(accountFactory, INameRegistry(address(nameRegistry)), INamePortal(address(0)), forwardingTable);
  }

  function _addDepositRow(address _token, IOxidePortal _portal, uint128 _beneficiaryFee) internal {
    vm.prank(OWNER);
    forwardingTable.addRow(_token, _portal, _depositFees(_beneficiaryFee));
  }

  function _switchToNewTableWithDepositFee(uint128 _beneficiaryFee) internal {
    _switchToNewTable();
    _listUnderlying(_depositFees(_beneficiaryFee));
  }

  function _switchToNewTable() internal {
    forwardingTable = ForwardingTableFixture.deployWithoutRows(ROLLUP_VERSION, TABLE_BENEFICIARY);
    depositSIPAFactory = new DepositSIPAFactory(forwardingTable);
  }

  function _listUnderlying(IForwardingTable.FactoryFees[] memory _fees) internal {
    ForwardingTableFixture.listAndHandOver(forwardingTable, IOxidePortal(address(portal)), _fees, OWNER);
  }

  function _depositFees(uint128 _beneficiaryFee) internal view returns (IForwardingTable.FactoryFees[] memory) {
    return _fees(_beneficiaryFee, DEPOSIT_SWEEP_TIP);
  }

  function _fees(uint128 _beneficiaryFee, uint128 _sweepTip)
    internal
    view
    returns (IForwardingTable.FactoryFees[] memory fees)
  {
    fees = new IForwardingTable.FactoryFees[](1);
    fees[0] = IForwardingTable.FactoryFees({
      sipaFactory: address(depositSIPAFactory), beneficiaryFee: _beneficiaryFee, sweepTip: _sweepTip
    });
  }

  function _depositIntent() internal pure returns (bytes memory) {
    return abi.encode(RECIPIENT_HASH);
  }

  function _sipa() internal returns (DepositSIPA) {
    return DepositSIPA(
      payable(depositSIPAFactory.deploySIPA(keccak256(_depositIntent()), _recoveryCommitment("recovery"), true))
    );
  }
}
