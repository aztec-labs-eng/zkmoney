// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;
import {RegistrationTestBase} from "./RegistrationTestBase.sol";
import {RegistrationSIPAFactory} from "@periphery/RegistrationSIPAFactory.sol";
import {Clones} from "@oz/proxy/Clones.sol";
import {INameRegistry} from "@periphery/interfaces/INameRegistry.sol";
import {Registration} from "@periphery/interfaces/IRegistrationController.sol";
import {SIPABase} from "@periphery/SIPABase.sol";
import {Errors} from "@periphery/Errors.sol";

contract RegistrationControllerTest is RegistrationTestBase {
  function _deadline() internal view returns (uint256) {
    return block.timestamp + 1 days;
  }

  function test_registerRejectsASIPAOfAFactoryThatIsNotWhitelisted() external {
    bytes memory registrationData = _registrationData(NAME_HASH, defaultOwner);
    RegistrationSIPAFactory other =
      new RegistrationSIPAFactory(accountFactory, INameRegistry(address(nameRegistry)), namePortal, forwardingTable);
    address sipa = other.deploySIPA(keccak256(registrationData), regRecovery, true);
    Registration memory registration;

    vm.prank(sipa);
    vm.expectRevert(abi.encodeWithSelector(Errors.RegistrationController__CallerNotSIPA.selector, sipa));
    registrationController.register(
      registration, _domainAuth(NAME_HASH, defaultOwner, nextNonce++, _deadline()), _noTerms()
    );
  }

  function test_registerRejectsACloneThatTheWhitelistedFactoryDidNotDeploy() external {
    bytes memory registrationData = _registrationData(NAME_HASH, defaultOwner);
    bytes memory args = abi.encode(
      SIPABase.Args({intentHash: keccak256(registrationData), recoveryCommitment: regRecovery, resweepable: true})
    );
    address clone = Clones.cloneWithImmutableArgs(registrationSIPAFactory.IMPLEMENTATION(), args);
    Registration memory registration;

    vm.prank(clone);
    vm.expectRevert(abi.encodeWithSelector(Errors.RegistrationController__CallerNotSIPA.selector, clone));
    registrationController.register(
      registration, _domainAuth(NAME_HASH, defaultOwner, nextNonce++, _deadline()), _noTerms()
    );
  }

  function test_setRegistrationFactoryFollowsTheRegistryOwner() external {
    address factory = makeAddr("factory");
    address newOwner = makeAddr("newOwner");
    vm.prank(OWNER);
    nameRegistry.transferOwnership(newOwner);

    vm.prank(OWNER);
    vm.expectRevert(Errors.RegistrationController__NotRegistryOwner.selector);
    registrationController.setRegistrationFactory(factory, true);

    vm.prank(newOwner);
    registrationController.setRegistrationFactory(factory, true);
    assertTrue(registrationController.isRegistrationFactory(factory));
  }
}
