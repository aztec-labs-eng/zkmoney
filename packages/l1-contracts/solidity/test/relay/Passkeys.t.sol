// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {ERC7821} from "@openzeppelin/contracts/account/extensions/draft-ERC7821.sol";
import {
  ERC7579Utils,
  Mode,
  ModePayload,
  ModeSelector
} from "@openzeppelin/contracts/account/utils/draft-ERC7579Utils.sol";
import {Execution} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {WebAuthn} from "@openzeppelin/contracts/utils/cryptography/WebAuthn.sol";
import {AccountMetadataRegistry} from "@periphery/AccountMetadataRegistry.sol";
import {AddPasskeyIntent} from "@periphery/AddPasskeySIPA.sol";
import {DAI, USDC, USDT} from "@periphery/MainnetAddresses.sol";
import {INamePortal} from "@periphery/interfaces/INamePortal.sol";
import {INameRegistry} from "@periphery/interfaces/INameRegistry.sol";
import {IOxideAccountFactory} from "@periphery/interfaces/IOxideAccountFactory.sol";
import {OxidePortalBase} from "@test/core/OxidePortalBase.t.sol";
import {AccountSignatures} from "@test/helpers/AccountSignatures.sol";
import {AddPasskeySIPAFixture} from "@test/periphery/AddPasskeySIPA.t.sol";
import {RelayerTransaction} from "@test/periphery/RelayerTransaction.sol";
import {RegistrationTestBase} from "@test/periphery/registration/RegistrationTestBase.sol";
import {RelayForkFixture} from "@test/relay/RelayForkFixture.sol";
import {RelayGasLimits} from "@test/relay/RelayGasLimits.sol";
import {RelaySpec} from "@test/relay/RelayHarness.sol";

/// The relay fork with an account that holds a passkey, a name and a user record.
abstract contract PasskeyRelayFixture is AddPasskeySIPAFixture, RelayForkFixture {
  function setUp() public virtual override(AddPasskeySIPAFixture, RelayForkFixture) {
    RelayForkFixture.setUp();
  }

  function _setupInbox() internal override(AddPasskeySIPAFixture, RelayForkFixture) {
    RelayForkFixture._setupInbox();
  }

  function _setupOutbox() internal override(OxidePortalBase, RelayForkFixture) {
    RelayForkFixture._setupOutbox();
  }

  function _deployAccountFactory()
    internal
    override(RegistrationTestBase, RelayForkFixture)
    returns (IOxideAccountFactory)
  {
    return RelayForkFixture._deployAccountFactory();
  }

  /// Points the name registry at a registry with no records: the account's next record write fills new slots.
  function _useEmptyRegistry() internal {
    AccountMetadataRegistry empty = new AccountMetadataRegistry(INameRegistry(address(nameRegistry)));
    vm.prank(OWNER);
    nameRegistry.updateAccountMetadataRegistry(address(empty));
  }

  /// The current passkey's assertion over `_challenge`, with the client data a browser sends: an origin, and the
  /// key Chrome appends at times. The longer client data is what decides the size of the request's args.
  function _browserAssertion(bytes32 _challenge) internal pure returns (bytes memory) {
    string memory clientDataJSON = string.concat(
      '{"type":"webauthn.get","challenge":"',
      Base64.encodeURL(abi.encodePacked(_challenge)),
      '","origin":"https://zk.money","crossOrigin":false,"other_keys_can_be_added_here":',
      '"do not compare clientDataJSON against a template. See https://goo.gl/yabPex"}'
    );
    bytes memory authenticatorData =
      abi.encodePacked(keccak256("rpIdHash"), WebAuthn.AUTH_DATA_FLAGS_UP | WebAuthn.AUTH_DATA_FLAGS_UV, bytes4(0));
    (bytes32 r, bytes32 s) =
      vm.signP256(CURRENT_PASSKEY, sha256(abi.encodePacked(authenticatorData, sha256(bytes(clientDataJSON)))));
    if (uint256(s) > AccountSignatures.P256_N / 2) {
      s = bytes32(AccountSignatures.P256_N - uint256(s));
    }
    return abi.encodePacked(bytes32(0), abi.encode(r, s, uint256(23), uint256(1), authenticatorData, clientDataJSON));
  }

  function _holdsNewRecord() internal view returns (bool) {
    AccountMetadataRegistry registry = AccountMetadataRegistry(nameRegistry.accountMetadataRegistry());
    try registry.getUserRecord(address(account)) returns (AccountMetadataRegistry.UserRecord memory record) {
      return record.l2Address == NEW_L2_ADDRESS;
    } catch {
      return false;
    }
  }
}

/// forge-config: default.isolate = true
contract AddPasskeyRelayGasTest is PasskeyRelayFixture {
  uint256 internal constant AMOUNT_18DEC = 10e18;
  uint256 internal constant AMOUNT_6DEC = 10e6;
  /// `MAX_ADD_PASSKEY_CALL_GAS` of `add_passkey.ts`.
  uint256 internal constant MAX_ADD_PASSKEY_CALL_GAS = 1_500_000;

  function test_GivenDai_ThenAnAddOfTheLongestPasskeyIntoAnEmptyRegistryHoldsItsLimit() external {
    _add("DAI", address(DAI), AMOUNT_18DEC, RelayGasLimits.ADD_PASSKEY_DAI);
  }

  function test_GivenUsdc_ThenAnAddOfTheLongestPasskeyIntoAnEmptyRegistryHoldsItsLimit() external {
    _add("USDC", address(USDC), AMOUNT_6DEC, RelayGasLimits.ADD_PASSKEY_USDC);
  }

  function test_GivenUsdt_ThenAnAddOfTheLongestPasskeyIntoAnEmptyRegistryHoldsItsLimit() external {
    _add("USDT", address(USDT), AMOUNT_6DEC, RelayGasLimits.ADD_PASSKEY_USDT);
  }

  /// The EntryPoint runs an operation only with its whole call gas at hand, so what the wallet may sign has to fit the
  /// cap. The USDT sweep has the most gas around the operation.
  function test_GivenTheMostCallGasTheWalletSigns_ThenTheAddRunsAtTheCap() external {
    AddPasskeyIntent memory intent = _addIntent();
    _execute(
      _relayCall(
        _fundedAdd(address(USDT), AMOUNT_6DEC, intent, MAX_ADD_PASSKEY_CALL_GAS), RelayGasLimits.ADD_PASSKEY_CAP
      )
    );
    assertEq(account.authKeyCount(), 2, "the passkey is added");
  }

  /// Adds a passkey with the longest metadata through an undeployed address. The user operation carries the call
  /// gas the wallet signs for a first record write in a new Inbox bucket, the largest it estimates.
  function _add(string memory _label, address _token, uint256 _amount, uint64 _limit) internal {
    _useEmptyRegistry();
    _nextBlock();
    AddPasskeyIntent memory intent = _addIntent();
    RelaySpec memory spec = _fundedAdd(_token, _amount, intent, _walletCallGas(intent));
    _measureFlow("add passkey", _label, "-", spec, _limit, RelayGasLimits.ADD_PASSKEY_CAP);

    assertEq(account.authKeyCount(), 2, "the passkey is added");
    assertTrue(_holdsNewRecord(), "the record is written");
  }

  /// Signs `_intent` with `_callGas`, funds its address and returns the sweep.
  function _fundedAdd(address _token, uint256 _amount, AddPasskeyIntent memory _intent, uint256 _callGas)
    internal
    returns (RelaySpec memory)
  {
    _intent.accountGasLimits = bytes32((VERIFICATION_GAS << 128) | _callGas);
    bytes memory data = abi.encode(_intent);
    deal(_token, addPasskeySIPAFactory.predictSIPA(keccak256(data), regRecovery, false), _amount);
    return _sweep(_token, data, abi.encode(_browserAssertion(entryPoint.getUserOpHash(_userOp(_intent)))));
  }

  function _sweep(address _token, bytes memory _data, bytes memory _proofs) internal view returns (RelaySpec memory) {
    return _spec(
      address(addPasskeySIPAFactory),
      abi.encodeCall(
        addPasskeySIPAFactory.deployAndSweep, (regRecovery, false, _token, TABLE_BENEFICIARY, _data, _proofs)
      )
    );
  }

  /// Three halves of the gas estimate of the account's batch, less the intrinsic gas, as `add_passkey.ts` pads it.
  function _walletCallGas(AddPasskeyIntent memory _intent) internal returns (uint256) {
    bytes memory callData = _userOp(_intent).callData;
    uint256 snapshot = vm.snapshotState();
    vm.prank(address(entryPoint));
    (bool ok,) = address(account).call(callData);
    uint256 estimate = (vm.lastCallGas().gasTotalUsed * 64) / 63;
    require(ok, "a direct run of the add reverted");
    vm.revertToState(snapshot);
    return ((estimate - RelayerTransaction.TX_INTRINSIC_GAS - RelayerTransaction.calldataGas(callData)) * 3) / 2;
  }
}

/// forge-config: default.isolate = true
contract RecordUpdateRelayGasTest is PasskeyRelayFixture {
  /// `RECORD_UPDATE_CALL_GAS` of `record_update.ts`, whose `USER_OP_VERIFICATION_GAS` is the fixture's
  /// `VERIFICATION_GAS`.
  uint256 internal constant RECORD_UPDATE_CALL_GAS = 480_000;

  bool internal updating;

  function test_GivenAnEmptyRegistry_ThenAFirstRecordWriteHoldsItsLimit() external {
    _useEmptyRegistry();
    _update("first write", RelayGasLimits.RECORD_UPDATE_FIRST_WRITE);
  }

  function test_GivenARecord_ThenAnOverwriteHoldsItsLimit() external {
    _update("overwrite", RelayGasLimits.RECORD_UPDATE_OVERWRITE);
  }

  /// Relays `handleOps` with the one user operation the wallet signs for a record update.
  function _update(string memory _variant, uint64 _limit) internal {
    PackedUserOperation[] memory ops = new PackedUserOperation[](1);
    ops[0] = _recordUpdateOp();
    updating = true;

    _measureFlow(
      "record update",
      _variant,
      "-",
      _spec(address(entryPoint), abi.encodeCall(entryPoint.handleOps, (ops, payable(address(account))))),
      _limit
    );
  }

  /// The batch of `record_update.ts`: set the user record, then notify the NamePortal.
  function _recordUpdateOp() internal view returns (PackedUserOperation memory op) {
    Execution[] memory batch = new Execution[](2);
    batch[0] = Execution(
      nameRegistry.accountMetadataRegistry(),
      0,
      abi.encodeCall(AccountMetadataRegistry.setUserRecord, (address(account), _newRecord()))
    );
    batch[1] = Execution(
      address(namePortal),
      0,
      abi.encodeCall(INamePortal.notify, (address(account), NAME_PORTAL_RECIPIENT, ROLLUP_VERSION))
    );
    Mode mode = ERC7579Utils.encodeMode(
      ERC7579Utils.CALLTYPE_BATCH, ERC7579Utils.EXECTYPE_DEFAULT, ModeSelector.wrap(0x00000000), ModePayload.wrap(0x00)
    );
    op.sender = address(account);
    op.nonce = entryPoint.getNonce(address(account), 0);
    op.callData = abi.encodeCall(ERC7821.execute, (Mode.unwrap(mode), abi.encode(batch)));
    op.accountGasLimits = bytes32((VERIFICATION_GAS << 128) | RECORD_UPDATE_CALL_GAS);
    op.signature = _browserAssertion(entryPoint.getUserOpHash(op));
  }

  /// `handleOps` does not revert when the batch fails, so a relay counts only once the record is written.
  function _relayHeld() internal view override returns (bool) {
    return !updating || _holdsNewRecord();
  }
}
