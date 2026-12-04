// A link SIPA claim as an L1 operation: what a claimer with no ETH broadcasts on L2 for a relayer to run.
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import type { Address, Hex } from 'viem';

import { type BroadcastL1Operation, L1OperationCondition } from './l1_operation_calldata.js';
import {
  type LinkSipaArgs,
  type LinkSipaClaim,
  encodeLinkSipaDeployAndClaim,
  encodeLinkSipaDeployAndReclaim,
} from './link_sipa.js';

function factoryOperation(factory: Address, claim: LinkSipaClaim, calldata: Hex): BroadcastL1Operation {
  return {
    target: EthAddress.fromString(factory),
    // The factory pays the claim's tip to its caller, in the claimed token.
    payoutToken: EthAddress.fromString(claim.token),
    calldata: Buffer.from(calldata.slice(2), 'hex'),
    condition: L1OperationCondition.immediate(),
  };
}

/** Runs the claim the link key signed, deploying the link SIPA first when it has no code. */
export function buildLinkSipaClaimOperation(
  factory: Address,
  args: LinkSipaArgs,
  claim: LinkSipaClaim,
  signature: Hex,
): BroadcastL1Operation {
  return factoryOperation(factory, claim, encodeLinkSipaDeployAndClaim(args, claim, signature));
}

/** Runs the claim the funder signed for an expired link. A relayer that runs it before the expiry reverts. */
export function buildLinkSipaReclaimOperation(
  factory: Address,
  args: LinkSipaArgs,
  claim: LinkSipaClaim,
  signature: Hex,
): BroadcastL1Operation {
  return factoryOperation(factory, claim, encodeLinkSipaDeployAndReclaim(args, claim, signature));
}
