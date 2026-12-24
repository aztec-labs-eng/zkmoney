// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {SIPABase} from "./SIPABase.sol";
import {SIPAFactoryBase} from "./SIPAFactoryBase.sol";
import {VerifiedDepositSIPA} from "./VerifiedDepositSIPA.sol";
import {IForwardingTable} from "./interfaces/IForwardingTable.sol";

contract VerifiedDepositSIPAFactory is SIPAFactoryBase {
  constructor(IForwardingTable table) SIPAFactoryBase(address(new VerifiedDepositSIPA(table))) {}

  function deployAndSweep(
    bytes32 recoveryCommitment,
    address token,
    address operationExecutor,
    bytes calldata intentData,
    bytes calldata proofs
  ) external {
    bytes32 intentHash = keccak256(intentData);
    address sipa = this.predictSIPA(intentHash, recoveryCommitment, true);
    if (sipa.code.length == 0) {
      this.deploySIPA(intentHash, recoveryCommitment, true);
    }
    SIPABase(sipa).sweep(token, operationExecutor, intentData, proofs);
  }
}
