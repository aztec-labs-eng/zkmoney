// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {ERC4337Utils} from "@openzeppelin/contracts/account/utils/draft-ERC4337Utils.sol";
import {OxidePortal} from "@core/OxidePortal.sol";
import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {IERC20} from "@oz/token/ERC20/IERC20.sol";
import {DAI} from "@periphery/MainnetAddresses.sol";
import {IForwardingTable} from "@periphery/interfaces/IForwardingTable.sol";
import {IOxideAccountFactory} from "@periphery/interfaces/IOxideAccountFactory.sol";
import {OxidePortalBase} from "@test/core/OxidePortalBase.t.sol";
import {MainnetForkFixture} from "@test/fork/MainnetForkFixture.sol";
import {RegistrationTestBase} from "@test/periphery/registration/RegistrationTestBase.sol";
import {RelayHarness} from "@test/relay/RelayHarness.sol";

/// The relay on the pinned mainnet fork: mainnet's EntryPoint and fee asset, Aztec's Inbox, and a DAI portal that
/// holds other deposits, whose table row takes no sweep tip and pays each factory's whole fee to the beneficiary.
abstract contract RelayForkFixture is MainnetForkFixture, RegistrationTestBase, RelayHarness {
  uint128 internal constant DAI_DEPOSIT_FEE = 0.4e18;
  uint128 internal constant DAI_REGISTRATION_FEE = 0.5e18;
  uint128 internal constant DAI_ADD_PASSKEY_FEE = 0.35e18;

  address internal constant MAINNET_FEE_ASSET = 0xA27EC0006e59f245217Ff08CD52A7E8b169E62D2;
  /// What a portal holds of its token before a flow, in the token's base units.
  uint256 internal constant PORTAL_HOLDINGS = 1e24;

  OxidePortal internal daiPortal;

  function setUp() public virtual override(OxidePortalBase, RegistrationTestBase) {
    _selectMainnetFork();
    bytes memory mainnetEntryPoint = address(ERC4337Utils.ENTRYPOINT_V08).code;
    super.setUp();
    vm.etch(address(entryPoint), mainnetEntryPoint);
    _registerSigner();

    daiPortal = _buildHoldingPortal(address(DAI));
    IForwardingTable.FactoryFees[] memory fees = new IForwardingTable.FactoryFees[](3);
    fees[0] = _fee(address(depositSIPAFactory), DAI_DEPOSIT_FEE);
    fees[1] = _fee(address(registrationSIPAFactory), DAI_REGISTRATION_FEE);
    fees[2] = _fee(address(addPasskeySIPAFactory), DAI_ADD_PASSKEY_FEE);
    vm.prank(OWNER);
    forwardingTable.addRow(address(DAI), IOxidePortal(address(daiPortal)), fees);

    _deployRelay();
  }

  /// A portal of `_token` that holds other deposits, as a live one does.
  function _buildHoldingPortal(address _token) internal returns (OxidePortal tokenPortal) {
    tokenPortal = _buildPortal(_token);
    deal(_token, address(tokenPortal), PORTAL_HOLDINGS);
  }

  /// Lists `_token` with a new portal that holds other deposits, and the fees of one factory.
  function _listToken(address _token, IForwardingTable.FactoryFees memory _factoryFees)
    internal
    returns (OxidePortal tokenPortal)
  {
    tokenPortal = _buildHoldingPortal(_token);
    IForwardingTable.FactoryFees[] memory fees = new IForwardingTable.FactoryFees[](1);
    fees[0] = _factoryFees;
    vm.prank(OWNER);
    forwardingTable.addRow(_token, IOxidePortal(address(tokenPortal)), fees);
  }

  function _fee(address _factory, uint128 _beneficiaryFee) internal pure returns (IForwardingTable.FactoryFees memory) {
    return IForwardingTable.FactoryFees({sipaFactory: _factory, beneficiaryFee: _beneficiaryFee, sweepTip: 0});
  }

  function _deployFeeAsset() internal pure override returns (IERC20) {
    return IERC20(MAINNET_FEE_ASSET);
  }

  function _setupInbox() internal virtual override {
    _wireRealInbox();
  }

  function _setupOutbox() internal virtual override(OxidePortalBase, RelayHarness) {
    RelayHarness._setupOutbox();
  }

  function _deployAccountFactory()
    internal
    virtual
    override(OxidePortalBase, RegistrationTestBase)
    returns (IOxideAccountFactory)
  {
    return RegistrationTestBase._deployAccountFactory();
  }
}
