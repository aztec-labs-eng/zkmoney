import { Fr } from '@aztec-labs/foundation/curves/bn254';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { describe, expect, test } from 'vitest';

import { decodeExecutorRelayerPayload } from '../executor.js';
import { deriveRecoveryCommitment } from '../sipa_recovery_commitment.js';
import { decodeMultiStepPayload } from './payload.js';
import { buildMultiStepPayoutCall } from './payout_call.js';

const executor = EthAddress.fromNumber(1);
const recipient = EthAddress.fromNumber(2);
const tipRecipient = EthAddress.fromNumber(3);

describe('multi-step payout call', () => {
  test('pays the tip to its recipient and everything else to the payee', () => {
    const call = buildMultiStepPayoutCall({ executor, recipient, relayerTip: 5n, tipRecipient });

    expect(call.executor).toEqual(executor);
    expect(decodeExecutorRelayerPayload(call.relayerPayload)).toEqual({ tipRecipient });
    expect(decodeMultiStepPayload(call.userPayload)).toEqual({
      relayerTip: 5n,
      recoveryCommitment: deriveRecoveryCommitment(Fr.ZERO, recipient).toString(),
      remainderRecipient: recipient.toChecksumString(),
      transfers: [],
      steps: [],
    });
  });

  test('refuses a zero recipient, whose refund would revert', () => {
    expect(() =>
      buildMultiStepPayoutCall({ executor, recipient: EthAddress.ZERO, relayerTip: 0n, tipRecipient }),
    ).toThrow(/needs a recipient/);
  });
});
