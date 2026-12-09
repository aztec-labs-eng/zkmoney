// The second transaction of a relayed exit, for a suite's portal: the SDK's `buildRelayExitRequest`, which the wallet
// calls, with the portal's enclave and the suite's node.
import type { ContractFunctionInteraction } from '@aztec-labs/aztec.js/contracts';
import type { AztecNode } from '@aztec-labs/aztec.js/node';

import type { WithdrawalInTx } from '@oxide/oxide-client/withdrawal_in_tx.js';
import { encodeFinalizationData } from '@oxide/oxide-lib/withdrawal_finalization_data.js';

import { type RelayWithdrawalWitness, relayWithdrawalCalldata } from '@obsidion/l1-contracts/relay_withdrawal.js';
import { type Address, type Hex, type PublicClient, bytesToHex } from 'viem';

import { buildRelayExitRequest, burnCheckpointArchive } from '../../../../sdk/src/oxide/withdrawal/relayExit.js';
import type { RelayLatencyOffer } from '../../../../sdk/src/services/relay/relayQuote.js';
import type { SentRelayRequest, SponsoredRelay } from '../../../../sdk/src/services/relay/sponsoredRelay.js';
import type { Portal } from '../portal/portal.js';

/** A relayed exit, ready to send. */
export interface RelayExit {
  /** The calls of the second tx: `subscribe` for a user without an allowance, then the relay request. */
  interactions: ContractFunctionInteraction[];
  /** The request as sent: its adapter call with the withdrawal's message as precondition, its quote and its id. */
  request: SentRelayRequest;
  withdrawalId: Hex;
  /** The checkpoint whose archive the TEE signature anchors: the burn's own. */
  anchorCheckpoint: number;
}

/**
 * Builds the relay request that finalizes `withdrawal`, a burn through the portal's plain withdrawal executor with no
 * relayer tip, once the burn's checkpoint is on L1. The portal's TEE signs at the archive of that checkpoint.
 */
export async function buildRelayExit(
  portal: Portal,
  node: AztecNode,
  l1: PublicClient,
  adapter: Address,
  relay: SponsoredRelay,
  withdrawal: WithdrawalInTx,
  latency?: RelayLatencyOffer,
): Promise<RelayExit> {
  const executor = portal.plainWithdrawalExecutor.address.toString() as Address;
  const { checkpointNumber } = await burnCheckpointArchive(node, withdrawal.txHash);
  const { interactions, requests, withdrawalId } = await buildRelayExitRequest(
    { node, signer: portal.signer, portal: portal.portalDomain, executor, l1 },
    {
      adapter,
      portal: portal.portal.address.toString() as Address,
      executor,
      burnTxHash: withdrawal.txHash.toString() as Hex,
      finalizationRequest: bytesToHex(encodeFinalizationData(withdrawal.finalizationData)),
    },
    relay,
    latency ? { latency } : {},
  );
  return { interactions, request: requests[0]!, withdrawalId, anchorCheckpoint: checkpointNumber };
}

/** The calldata that aztec-relay's executor sends for the exit's request with `witness`. */
export function relayExitCalldata(exit: RelayExit, witness: RelayWithdrawalWitness): Hex {
  const { target, calldata } = exit.request.operation;
  return relayWithdrawalCalldata(
    {
      target: target.toString() as Address,
      selector: calldata.readUInt32BE(0),
      args: bytesToHex(calldata.subarray(4)),
    },
    witness,
  );
}
