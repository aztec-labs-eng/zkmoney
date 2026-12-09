import {
  type Address,
  type Hex,
  concatHex,
  encodeAbiParameters,
  hexToNumber,
  pad,
  size,
  slice,
  toFunctionSelector,
} from 'viem';

import { RelayWithdrawalAdapterAbi } from './artifacts.js';

type AdapterFunction = Extract<(typeof RelayWithdrawalAdapterAbi)[number], { type: 'function' }>;

/** The adapter's functions by the bytes of user payload that each holds, smallest first. */
const TIERS = [
  { capacity: 4 * 32, name: 'withdraw4' },
  { capacity: 32 * 32, name: 'withdraw32' },
  { capacity: 128 * 32, name: 'withdraw128' },
] as const satisfies readonly { capacity: number; name: AdapterFunction['name'] }[];

/** The most bytes of user payload that a withdrawal through the adapter can carry. */
export const RELAY_WITHDRAWAL_MAX_USER_PAYLOAD_BYTES = TIERS[TIERS.length - 1]!.capacity;

/** The Outbox witness arguments that end every adapter function. aztec-relay's executor appends them. */
const WITNESS_ARGS = 4;

const TEE_SIGNATURE_BYTES = 65;

/** What `OxidePortal.withdraw` takes, less the Outbox witness and the relayer payload. */
export interface RelayWithdrawal {
  /** The `RelayWithdrawalAdapter`, the target of the relay request. */
  adapter: Address;
  portal: Address;
  content: {
    executor: Address;
    userPayloadHash: Hex;
    amount: bigint;
    proverTip: bigint;
    randomness: bigint;
  };
  /** Must set a relayer tip of zero: the adapter names no tip recipient, because the relay vault pays the relayer. */
  userPayload: Hex;
  checkpointNumber: bigint;
  withdrawalId: Hex;
  /** The TEE's finalization signature, as the 65 bytes `r || s || v`. */
  teeSignature: Hex;
}

/** The L1 call of a relay request. `args` is what the request's `argsHash` commits to. */
export interface RelayWithdrawalCall {
  target: Address;
  selector: number;
  args: Hex;
}

/** The Outbox witness of a withdrawal's L2-to-L1 message. */
export interface RelayWithdrawalWitness {
  epoch: bigint;
  numCheckpointsInEpoch: bigint;
  leafIndex: bigint;
  path: Hex[];
}

/**
 * The relay request call that finalizes a withdrawal through the `RelayWithdrawalAdapter`. The request names the
 * withdrawal's L2-to-L1 message as its precondition message, so the executor appends that message's Outbox witness
 * to `args`.
 */
export function encodeRelayWithdrawal(withdrawal: RelayWithdrawal): RelayWithdrawalCall {
  const userPayloadLength = size(withdrawal.userPayload);
  const tier = TIERS.find(t => userPayloadLength <= t.capacity);
  if (!tier) {
    throw new Error(
      `User payload of ${userPayloadLength} bytes exceeds the ${RELAY_WITHDRAWAL_MAX_USER_PAYLOAD_BYTES} bytes a relayed withdrawal can carry.`,
    );
  }
  if (size(withdrawal.teeSignature) !== TEE_SIGNATURE_BYTES) {
    throw new Error(`TEE signature must contain exactly ${TEE_SIGNATURE_BYTES} bytes.`);
  }

  const abiFunction = adapterFunction(tier.name);
  const padded = pad(withdrawal.userPayload, { dir: 'right', size: tier.capacity });
  const words = Array.from({ length: tier.capacity / 32 }, (_, i) => slice(padded, i * 32, (i + 1) * 32));
  const args = encodeAbiParameters(abiFunction.inputs.slice(0, -WITNESS_ARGS), [
    {
      portal: withdrawal.portal,
      content: withdrawal.content,
      userPayloadLength: BigInt(userPayloadLength),
      checkpointNumber: withdrawal.checkpointNumber,
      withdrawalId: withdrawal.withdrawalId,
      teeSignatureR: slice(withdrawal.teeSignature, 0, 32),
      teeSignatureS: slice(withdrawal.teeSignature, 32, 64),
      teeSignatureV: hexToNumber(slice(withdrawal.teeSignature, 64, 65)),
    },
    words,
  ]);
  return {
    target: withdrawal.adapter,
    selector: hexToNumber(toFunctionSelector(abiFunction)),
    args,
  };
}

/**
 * The calldata that aztec-relay's executor sends for `call`, for example to estimate the gas limit of the request
 * once the witness exists.
 */
export function relayWithdrawalCalldata(call: RelayWithdrawalCall, witness: RelayWithdrawalWitness): Hex {
  const pathOffset = BigInt(size(call.args) + WITNESS_ARGS * 32);
  const words = [
    witness.epoch,
    witness.numCheckpointsInEpoch,
    witness.leafIndex,
    pathOffset,
    BigInt(witness.path.length),
  ];
  return concatHex([
    pad(`0x${call.selector.toString(16)}`, { size: 4 }),
    call.args,
    ...words.map(word => pad(`0x${word.toString(16)}`, { size: 32 })),
    ...witness.path,
  ]);
}

function adapterFunction(name: AdapterFunction['name']): AdapterFunction {
  const abiFunction = RelayWithdrawalAdapterAbi.find(item => item.type === 'function' && item.name === name);
  if (!abiFunction) {
    throw new Error(`RelayWithdrawalAdapter has no function ${name}.`);
  }
  return abiFunction as AdapterFunction;
}
