import { EthAddress } from '@aztec-labs/foundation/eth-address';

const RELAYER_PAYLOAD_BYTES = EthAddress.SIZE_IN_BYTES;

export interface ExecutorCall {
  executor: EthAddress;
  userPayload: Buffer;
  relayerPayload: Buffer;
}

export function withdrawalExecutionAmount(amount: bigint, proverTip: bigint): bigint {
  if (proverTip > amount) {
    throw new Error('Withdrawal prover tip exceeds the withdrawal amount.');
  }
  return amount - proverTip;
}

export interface ExecutorRelayerPayload {
  tipRecipient: EthAddress;
}

export function encodeExecutorRelayerPayload(payload: ExecutorRelayerPayload): Buffer {
  return payload.tipRecipient.toBuffer();
}

export function decodeExecutorRelayerPayload(payload: Buffer): ExecutorRelayerPayload {
  assertPayloadLength(payload, RELAYER_PAYLOAD_BYTES, 'Executor relayer');
  return { tipRecipient: EthAddress.fromBuffer(payload) };
}

export function assertPayloadLength(payload: Buffer, bytes: number, label: string): void {
  if (payload.length !== bytes) {
    throw new Error(`${label} payload must contain exactly ${bytes} bytes.`);
  }
}

export function assertCanonicalAddressWord(payload: Buffer, offset: number, label: string): void {
  if (payload.subarray(offset, offset + 12).some(byte => byte !== 0)) {
    throw new Error(`${label} address has non-zero padding.`);
  }
}
