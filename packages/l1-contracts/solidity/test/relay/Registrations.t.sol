// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {DAI, USDC, USDT} from "@periphery/MainnetAddresses.sol";
import {OxideAccount} from "@periphery/OxideAccount.sol";
import {RegistrationController} from "@periphery/RegistrationController.sol";
import {INameRegistry} from "@periphery/interfaces/INameRegistry.sol";
import {RelayForkFixture} from "@test/relay/RelayForkFixture.sol";
import {RelayGasLimits} from "@test/relay/RelayGasLimits.sol";
import {RelaySpec} from "@test/relay/RelayHarness.sol";

/// forge-config: default.isolate = true
contract RegistrationRelayGasTest is RelayForkFixture {
  uint256 internal constant QUOTE_18DEC = 16e18;
  uint256 internal constant QUOTE_6DEC = 16e6;

  /// A platform passkey's credential id, which the wallet installs as the key's metadata.
  uint256 internal constant DEVICE_METADATA_BYTES = 32;
  /// The longest credential id the wallet takes for a backup passkey, and that id inside a backup key's envelope.
  uint256 internal constant LONGEST_DEVICE_METADATA_BYTES = 128;
  uint256 internal constant LONGEST_BACKUP_METADATA_BYTES = 223;

  function setUp() public override {
    super.setUp();
    registrationController = new RegistrationController(
      INameRegistry(address(nameRegistry)), IERC20(address(DAI)), REGISTRATION_MIN, REGISTRATION_FEE
    );
    _allowRegistrationFactory(registrationController);
    _setController(address(registrationController));
  }

  function test_GivenDai_ThenARegistrationWithOnePasskeyHoldsItsLimit() external {
    _register("DAI", address(DAI), QUOTE_18DEC, _devicePasskey(), RelayGasLimits.REGISTRATION_DAI);
  }

  function test_GivenUsdc_ThenARegistrationWithOnePasskeyHoldsItsLimit() external {
    _register("USDC", address(USDC), QUOTE_6DEC, _devicePasskey(), RelayGasLimits.REGISTRATION_USDC);
  }

  function test_GivenUsdt_ThenARegistrationWithOnePasskeyHoldsItsLimit() external {
    _register("USDT", address(USDT), QUOTE_6DEC, _devicePasskey(), RelayGasLimits.REGISTRATION_USDT);
  }

  function test_GivenUsdtAndTwoPasskeysWithTheLongestMetadata_ThenTheRegistrationHoldsItsLimit() external {
    OxideAccount.AuthKeyEntry[] memory keys = new OxideAccount.AuthKeyEntry[](2);
    keys[0] = OxideAccount.AuthKeyEntry({key: r1Key, metadata: _metadata(LONGEST_DEVICE_METADATA_BYTES)});
    keys[1] = OxideAccount.AuthKeyEntry({
      key: _r1KeyOf(uint256(keccak256("relay.backup")) % P256_N), metadata: _metadata(LONGEST_BACKUP_METADATA_BYTES)
    });

    _register(
      "USDT, device and backup passkeys, longest metadata",
      address(USDT),
      QUOTE_6DEC,
      keys,
      RelayGasLimits.REGISTRATION_LONGEST_METADATA
    );
  }

  /// Registers a name for an undeployed account through an undeployed registration address, under signed terms.
  function _register(
    string memory _label,
    address _token,
    uint256 _amount,
    OxideAccount.AuthKeyEntry[] memory _keyList,
    uint64 _limit
  ) internal {
    (, uint256 key) = makeAddrAndKey("relay.registrant");
    address owner = _ownerOf(key);
    bytes memory data = _registrationData(NAME_HASH, owner);
    RelaySpec memory sweep = _sweep(_token, data, _proofs(key, owner, data, _keyList));
    deal(_token, _predictRegistrationSIPA(data), _amount);
    uint256 paid = DAI.balanceOf(TABLE_BENEFICIARY);

    _measureFlow("registration", _label, "-", sweep, _limit, RelayGasLimits.REGISTRATION_CAP);

    assertEq(DAI.balanceOf(TABLE_BENEFICIARY) - paid, REGISTRATION_FEE, "the beneficiary gets the signed fee alone");
    assertEq(nameRegistry.ownerOf(NAME_HASH), owner, "the name is registered");
    assertEq(OxideAccount(payable(owner)).authKeyCount(), _keyList.length, "every passkey is installed");
  }

  function _sweep(address _token, bytes memory _data, bytes memory _proofData)
    internal
    view
    returns (RelaySpec memory)
  {
    return _spec(
      address(registrationSIPAFactory),
      abi.encodeCall(
        registrationSIPAFactory.deployAndSweep, (regRecovery, true, _token, TABLE_BENEFICIARY, _data, _proofData)
      )
    );
  }

  function _proofs(uint256 _key, address _owner, bytes memory _data, OxideAccount.AuthKeyEntry[] memory _keyList)
    internal
    returns (bytes memory)
  {
    uint256 deadline = block.timestamp + 1 days;
    return _regProofs(
      vm.addr(_key),
      _consentSig(_key, _data),
      _domainAuth(NAME_HASH, _owner, nextNonce++, deadline),
      _signedTerms(NAME_HASH, _owner, REGISTRATION_FEE, REGISTRATION_MIN, nextNonce++, deadline),
      _r1InstallOf(_key, _owner, _keyList)
    );
  }

  function _devicePasskey() internal view returns (OxideAccount.AuthKeyEntry[] memory keys) {
    keys = new OxideAccount.AuthKeyEntry[](1);
    keys[0] = OxideAccount.AuthKeyEntry({key: r1Key, metadata: _metadata(DEVICE_METADATA_BYTES)});
  }

  /// Metadata with no zero byte: every word costs a fresh storage slot.
  function _metadata(uint256 _length) internal pure returns (bytes memory metadata) {
    metadata = new bytes(_length);
    for (uint256 i = 0; i < _length; i++) {
      metadata[i] = bytes1(uint8(1 + (i % 255)));
    }
  }
}
