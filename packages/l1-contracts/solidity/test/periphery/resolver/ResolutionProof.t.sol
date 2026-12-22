// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;
import {IVerifier} from "@aztec/core/interfaces/IVerifier.sol";

import {AccountMetadataRegistry} from "@periphery/AccountMetadataRegistry.sol";
import {Resolver} from "@periphery/Resolver.sol";
import {RecoveryCommitmentLib} from "@periphery/RecoveryCommitmentLib.sol";
import {HonkVerifier} from "../../../src/pinned/PinnedResolverVerifier.sol";
import {RegistriesTestBase} from "@test/periphery/registries/RegistriesTestBase.sol";

// test/fixtures/resolver_proof.json is a proof that @obsidion/resolver-proof's generateResolutionProof made from the
// fixture's `input`, so these tests check the pinned verifier against the circuit and the prover's settings. A change
// to the circuit or to the settings needs a new fixture.
contract ResolutionProofTest is RegistriesTestBase {
  uint256 internal constant SECONDS_PER_DAY = 86_400;

  bytes internal proof;
  bytes32[] internal publicInputs;
  address internal account;
  uint256 internal day;
  IVerifier internal pinned;

  function setUp() public override {
    super.setUp();
    string memory json = vm.readFile("test/fixtures/resolver_proof.json");
    proof = vm.parseJsonBytes(json, ".proof");
    publicInputs = vm.parseJsonBytes32Array(json, ".publicInputs");
    account = vm.parseJsonAddress(json, ".input.account");
    day = vm.parseJsonUint(json, ".input.day");
    pinned = IVerifier(address(new HonkVerifier()));
  }

  function _verifies(bytes32[] memory inputs) internal view returns (bool) {
    try pinned.verify(proof, inputs) returns (bool ok) {
      return ok;
    } catch {
      return false;
    }
  }

  function test_thePinnedVerifierAcceptsTheFixtureProof() public view {
    assertEq(publicInputs.length, 6);
    assertEq(publicInputs[3], bytes32(uint256(uint160(account))));
    assertEq(uint256(publicInputs[5]), day);
    assertTrue(_verifies(publicInputs));
  }

  function test_thePinnedVerifierRefusesAnotherPublicInput() public view {
    for (uint256 i = 0; i < publicInputs.length; i++) {
      bytes32[] memory inputs = publicInputs;
      inputs[i] = bytes32(uint256(inputs[i]) ^ 1);
      assertFalse(_verifies(inputs));
    }
  }

  function test_resolvesTheFixtureProofAgainstTheAccountsRecord() public {
    Resolver pinnedResolver = new Resolver(nameRegistry, depositSIPAFactory, pinned);
    AccountMetadataRegistry.UserRecord memory record = _recordFixture();
    record.sharedSecretCommitment = publicInputs[2];
    record.l2Address = publicInputs[4];
    _registerDefaultResolverOperator();
    _registerUser(account, NAME_HASH, record);
    vm.warp(day * SECONDS_PER_DAY + 12 hours);

    address expected = depositSIPAFactory.predictSIPA(
      keccak256(abi.encode(publicInputs[0])),
      RecoveryCommitmentLib.deriveRecoveryCommitment(publicInputs[1], account),
      true
    );
    bytes memory result =
      pinnedResolver.resolveWithProof(abi.encode(proof, publicInputs, expected), abi.encode(NAME_HASH, false));
    assertEq(abi.decode(result, (address)), expected);
  }
}
