// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.27;

import {IOxidePortal} from "@core/interfaces/IOxidePortal.sol";
import {IVerifiedOxidePortal} from "@core/interfaces/IVerifiedOxidePortal.sol";
import {MessageRootLib} from "@core/lib/MessageRootLib.sol";
import {Errors} from "@periphery/Errors.sol";
import {SIPABase} from "./SIPABase.sol";
import {IForwardingTable} from "./interfaces/IForwardingTable.sol";

contract VerifiedDepositSIPA is SIPABase {
  constructor(IForwardingTable table) SIPABase(table) {}

  function _execute(address token, bytes calldata intentData, bytes calldata proofs)
    internal
    override
    returns (Routing memory)
  {
    require(_args().resweepable, Errors.VerifiedDepositSIPA__NotResweepable());
    bytes32 recipientCommitment = abi.decode(intentData, (bytes32));
    (uint256 maxAmount, uint256 deadline, MessageRootLib.Witness memory witness) =
      abi.decode(proofs, (uint256, uint256, MessageRootLib.Witness));
    (IOxidePortal portal,,,) = FORWARDING_TABLE.rowFor(token, SIPA_FACTORY);
    IVerifiedOxidePortal(address(portal)).authorizeDeposit(recipientCommitment, maxAmount, deadline, witness);
    return Routing({token: token, fee: 0, remainderRecipient: recipientCommitment});
  }
}
