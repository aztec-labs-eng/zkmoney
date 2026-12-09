// The second transaction of a relayed exit: the relay request that finalizes a withdrawal whose burn is already in a
// block. The SDK has no builder for it, so this module is the one place that makes the request, from oxide-client's
// finalization steps and `encodeRelayWithdrawal`.
import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import type { ContractFunctionInteraction } from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import type { AztecNode } from '@aztec-labs/aztec.js/node';
import { BlockNumber } from '@aztec-labs/foundation/branded-types';
import type { Buffer32 } from '@aztec-labs/foundation/buffer';

import { resolveArchive } from '@oxide/oxide-client/archive_ref.js';
import { resolveWithdrawal, signWithdrawalFinalization } from '@oxide/oxide-client/utils/withdrawal.js';
import type { WithdrawalInTx } from '@oxide/oxide-client/withdrawal_in_tx.js';
import { toOutboxWithdrawal } from '@oxide/oxide-lib/withdrawal_finalization_data.js';

import {
  type RelayL1Operation,
  type RelayQuote,
  relayL1Operation,
  relayL1OperationOf,
  relayRequestId,
  relaySubscribeCall,
} from '@obsidion/app-client/relay_calls.js';
import { type RelayWithdrawalCall, encodeRelayWithdrawal } from '@obsidion/l1-contracts/relay_withdrawal.js';
import type { Address, Hex } from 'viem';

import {
  RELAY_GAS_PRICE_HEADROOM_PERCENT,
  RELAY_TIP_GAS,
  readRelayPricing,
} from '../../../../sdk/src/services/relay/relayQuote.js';
import { type SponsoredRelay, isRelaySubscribed } from '../../../../sdk/src/services/relay/sponsoredRelay.js';
import type { Portal } from '../portal/portal.js';

/** The gas limit of a relayed plain withdrawal through `withdraw4`, which measures about 170k. */
export const RELAY_EXIT_GAS_LIMIT = 250_000n;
/** How long a relayer may run a relayed exit: room for the proof of the burn's epoch, within the ledger's day. */
const RELAY_EXIT_TTL_SECONDS = 12n * 3600n;

/** A relayed exit, ready to request: the adapter call, and what the TEE signed for it. */
export interface RelayExit {
  call: RelayWithdrawalCall;
  /** The call with the withdrawal's L2-to-L1 message as its precondition, sent by the burn tx. */
  operation: RelayL1Operation;
  withdrawalId: Buffer32;
  /** The checkpoint whose archive the TEE signature anchors. */
  checkpointNumber: bigint;
}

/** The archive after the last block of the checkpoint that holds `blockNumber`. The checkpoint must be on L1. */
export async function archiveOfCheckpointWith(
  node: AztecNode,
  blockNumber: number,
): Promise<{ root: Fr; checkpointNumber: number }> {
  const block = await node.getBlock(BlockNumber(blockNumber));
  if (!block) {
    throw new Error(`Block ${blockNumber} is not on the node`);
  }
  const [checkpoint] = await node.getCheckpointsData({ from: block.checkpointNumber, limit: 1 });
  if (!checkpoint || checkpoint.checkpointNumber !== block.checkpointNumber) {
    throw new Error(`Checkpoint ${block.checkpointNumber} of block ${blockNumber} is not on L1 yet`);
  }
  return { root: checkpoint.archive.root, checkpointNumber: checkpoint.checkpointNumber };
}

/**
 * Has the portal's TEE sign the finalization of `withdrawal` at `archiveRoot`, and encodes the adapter call that
 * finalizes it. The withdrawal must set a relayer tip of zero.
 */
export async function buildRelayExit(
  portal: Portal,
  adapter: Address,
  withdrawal: WithdrawalInTx,
  archiveRoot: Fr,
): Promise<RelayExit> {
  const ctx = portal.l1Context();
  const resolved = await resolveWithdrawal(ctx, withdrawal);
  const archive = await resolveArchive(ctx.chain, archiveRoot);
  const finalization = await signWithdrawalFinalization(ctx, {
    txHash: resolved.txHash,
    anchorBlockHash: resolved.anchorBlockHash,
    withdrawalSignature: resolved.finalizationData.withdrawalSignature,
    archive,
    messageHash: resolved.messageHash,
  });
  const content = toOutboxWithdrawal(resolved.finalizationData);
  const call = encodeRelayWithdrawal({
    adapter,
    portal: portal.portal.address.toString() as Address,
    content: {
      executor: content.executor.toString() as Address,
      userPayloadHash: content.userPayloadHash.toString() as Hex,
      amount: content.amount,
      proverTip: content.proverTip,
      randomness: content.randomness.toBigInt(),
    },
    userPayload: `0x${resolved.finalizationData.userPayload.toString('hex')}`,
    checkpointNumber: BigInt(archive.checkpointNumber),
    withdrawalId: finalization.withdrawalId.toString() as Hex,
    teeSignature: finalization.signature.toString() as Hex,
  });
  return {
    call,
    operation: relayL1OperationOf(call, { message: resolved.messageHash, txHash: resolved.txHash }),
    withdrawalId: finalization.withdrawalId,
    checkpointNumber: BigInt(archive.checkpointNumber),
  };
}

/**
 * The quote of a relayed exit at the current L1 price, as the SDK quotes its other requests. `latency` offers the
 * first prover of the request's checkpoint a tip, due by the request's own deadline.
 */
export async function quoteRelayExit(relay: SponsoredRelay, latency?: { tip: bigint }): Promise<RelayQuote> {
  const pricing = await readRelayPricing(relay.l1Client, relay.rollup);
  const deadline = pricing.l1Timestamp + RELAY_EXIT_TTL_SECONDS;
  return {
    gasLimit: RELAY_EXIT_GAS_LIMIT,
    maxAztecPerGas: (pricing.aztecPerGas * RELAY_GAS_PRICE_HEADROOM_PERCENT + 99n) / 100n,
    relayTip: RELAY_TIP_GAS * pricing.aztecPerGas,
    deadline,
    latencyTip: latency?.tip ?? 0n,
    latencyDeadline: latency ? deadline : 0n,
    salt: Fr.random(),
  };
}

/**
 * The calls of the exit's second transaction: `subscribe` when `relay.user` holds no allowance, then the relay
 * request. `id` is the request's id on the vault.
 */
export async function relayExitInteractions(
  relay: SponsoredRelay,
  exit: RelayExit,
  quote: RelayQuote,
): Promise<{ interactions: ContractFunctionInteraction[]; id: Hex }> {
  const user: AztecAddress = relay.user;
  const subscribed = await isRelaySubscribed(relay.sponsor, user);
  return {
    interactions: [
      ...(subscribed ? [] : [relaySubscribeCall(relay.sponsor, user)]),
      relayL1Operation(relay.sponsor, user, exit.operation, quote),
    ],
    id: relayRequestId(relay.sponsor.address, exit.operation, quote),
  };
}
