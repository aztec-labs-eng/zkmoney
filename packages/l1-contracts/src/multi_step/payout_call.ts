import { Fr } from '@aztec-labs/foundation/curves/bn254';
import type { EthAddress } from '@aztec-labs/foundation/eth-address';

import { type ExecutorCall, encodeExecutorRelayerPayload } from '../executor.js';
import { deriveRecoveryCommitment } from '../sipa_recovery_commitment.js';
import { encodeMultiStepPayload } from './payload.js';

/**
 * The `MultiStepExecutor` call that pays `relayerTip` to `tipRecipient` and the rest to `recipient`, for a refund. It
 * runs no step, so nobody needs its `recover`: the recovery commits to `recipient` under a zero salt.
 */
export function buildMultiStepPayoutCall(args: {
  executor: EthAddress;
  recipient: EthAddress;
  relayerTip: bigint;
  tipRecipient: EthAddress;
}): ExecutorCall {
  if (args.recipient.isZero()) {
    throw new Error('A multi-step payout needs a recipient, else the executor reverts');
  }
  return {
    executor: args.executor,
    userPayload: encodeMultiStepPayload({
      relayerTip: args.relayerTip,
      recoveryCommitment: deriveRecoveryCommitment(Fr.ZERO, args.recipient).toString(),
      remainderRecipient: args.recipient.toChecksumString(),
      transfers: [],
      steps: [],
    }),
    relayerPayload: encodeExecutorRelayerPayload({ tipRecipient: args.tipRecipient }),
  };
}
