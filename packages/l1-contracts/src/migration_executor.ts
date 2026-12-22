import { Fr } from '@aztec-labs/aztec.js/fields';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { type Hex, decodeAbiParameters, encodeAbiParameters } from 'viem';

import { type ExecutorCall, assertPayloadLength, encodeExecutorRelayerPayload } from './executor.js';

const USER_PAYLOAD_PARAMETERS = [{ type: 'bytes32' }, { type: 'uint256' }] as const;
const USER_PAYLOAD_BYTES = 64;

export interface MigrationPayload {
  recipientCommitment: Fr;
  relayerTip: bigint;
}

export type RecipientCommitmentInput = Fr | Hex;

export function encodeMigrationPayload(payload: {
  recipientCommitment: RecipientCommitmentInput;
  relayerTip: bigint;
}): Buffer {
  const recipientCommitment = toRecipientCommitment(payload.recipientCommitment);
  if (payload.relayerTip < 0n) {
    throw new Error('Migration relayer tip must not be negative.');
  }
  return Buffer.from(
    encodeAbiParameters(USER_PAYLOAD_PARAMETERS, [recipientCommitment.toString() as Hex, payload.relayerTip]).slice(2),
    'hex',
  );
}

export function decodeMigrationPayload(payload: Buffer): MigrationPayload {
  assertPayloadLength(payload, USER_PAYLOAD_BYTES, 'Migration user');
  const [recipientCommitment, relayerTip] = decodeAbiParameters(
    USER_PAYLOAD_PARAMETERS,
    `0x${payload.toString('hex')}`,
  );
  return { recipientCommitment: toRecipientCommitment(recipientCommitment), relayerTip };
}

export function migratedAmount(executorAmount: bigint, relayerTip: bigint): bigint {
  if (relayerTip > executorAmount) {
    throw new Error(`Migration relayer tip ${relayerTip} exceeds the executor amount ${executorAmount}.`);
  }
  if (relayerTip === executorAmount) {
    throw new Error('Migration leaves nothing to deposit into the new portal.');
  }
  return executorAmount - relayerTip;
}

export function buildMigrationExecutorCall(args: {
  executor: EthAddress;
  recipientCommitment: RecipientCommitmentInput;
  relayerTip?: bigint;
  tipRecipient?: EthAddress;
}): ExecutorCall {
  const relayerTip = args.relayerTip ?? 0n;
  const userPayload = encodeMigrationPayload({ recipientCommitment: args.recipientCommitment, relayerTip });
  const relayerPayload = encodeExecutorRelayerPayload({ tipRecipient: args.tipRecipient ?? EthAddress.ZERO });
  return { executor: args.executor, userPayload, relayerPayload };
}

function toRecipientCommitment(input: RecipientCommitmentInput): Fr {
  let commitment: Fr;
  if (input instanceof Fr) {
    commitment = input;
  } else {
    const bytes = Buffer.from(input.replace(/^0x/, ''), 'hex');
    if (bytes.length !== Fr.SIZE_IN_BYTES) {
      throw new Error(`Migration recipient commitment must contain exactly ${Fr.SIZE_IN_BYTES} bytes.`);
    }
    try {
      commitment = Fr.fromBuffer(bytes);
    } catch {
      throw new Error('Migration recipient commitment is not a field element.');
    }
  }
  if (commitment.isZero()) {
    throw new Error('Migration recipient commitment must not be zero.');
  }
  return commitment;
}
