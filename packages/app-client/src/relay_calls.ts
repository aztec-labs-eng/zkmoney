// The RelaySponsor calls that need no generated bindings. They are typed against structural slices of the contract
// interface, as the Broadcaster calls are. The request encoding is `@aztec-relay/relay-lib`'s.
import { type AztecAddress, EthAddress } from '@aztec-labs/aztec.js/addresses';
import type { ContractFunctionInteraction } from '@aztec-labs/aztec.js/contracts';
import type { Fr } from '@aztec-labs/aztec.js/fields';
import type { TxHash } from '@aztec-labs/stdlib/tx';

import { type RelayRequestParams, toRelayRequest, toRequestRelayCall } from '@aztec-relay/relay-lib/payload.js';
import { type RelayRequest, computeRequestId, maxCost, splitCalldata } from '@aztec-relay/relay-lib/request.js';
import {
  type BroadcastL1Operation,
  L1OperationConditionKind,
} from '@obsidion/l1-contracts/l1_operation_calldata.js';

import type { Address, Hex } from 'viem';

/** The sizes of `args` that the sponsor has a relay function for, in 31-byte fields. */
export const RELAY_ARGS_FIELDS = [16, 32, 64, 128, 256, 512, 1024, 2048] as const;
export type RelayMethod = `relay_${(typeof RELAY_ARGS_FIELDS)[number]}_fields`;

/** The most calldata that a request carries: the selector and the arguments of the largest relay function. */
export const MAX_RELAY_CALLDATA_BYTES = 4 + Math.max(...RELAY_ARGS_FIELDS) * 31;

/** An L1 call that a relayer runs once it sees the request, and again after each revert until the deadline. */
export interface RelayL1Operation {
  target: EthAddress;
  /** The selector and the arguments of the call. */
  calldata: Buffer;
  /**
   * An L2-to-L1 message that the call consumes. The relayer waits for the proof that puts it in the Outbox, and the
   * executor appends its witness to the calldata, so the arguments must be static. `txHash` names the L2 tx that sent
   * the message. Absent: the tx of the request.
   */
  precondition?: { message: Fr; txHash?: TxHash };
}

/**
 * An L1 call given as its target, selector and arguments, the shape that `encodeRelayWithdrawal` of
 * `@obsidion/l1-contracts` returns, as a {@link RelayL1Operation}.
 */
export function relayL1OperationOf(
  call: { target: Address; selector: number; args: Hex },
  precondition?: RelayL1Operation['precondition'],
): RelayL1Operation {
  const selector = Buffer.alloc(4);
  selector.writeUInt32BE(call.selector);
  return {
    target: EthAddress.fromString(call.target),
    calldata: Buffer.concat([selector, Buffer.from(call.args.slice(2), 'hex')]),
    ...(precondition ? { precondition } : {}),
  };
}

/** What a request pays, and until when. `SPEC.md` of aztec-relay describes each field. */
export interface RelayQuote {
  gasLimit: bigint;
  maxAztecPerGas: bigint;
  relayTip: bigint;
  /** The L1 timestamp after which the call cannot run: at most a day after the anchor block of the L2 tx. */
  deadline: bigint;
  latencyTip: bigint;
  latencyDeadline: bigint;
  salt: Fr;
}

/** `RelayParams` of the ledger, as `relay-lib` encodes them. */
type RelayParamsArg = ReturnType<typeof toRequestRelayCall>['args'][0];

/** The slice of the RelaySponsor bindings that {@link relayL1Operation} and {@link relaySubscribeCall} use. */
export interface RelaySponsor {
  methods: {
    [M in RelayMethod]: (user: AztecAddress, params: RelayParamsArg, args: Fr[]) => ContractFunctionInteraction;
  } & {
    subscribe: (user: AztecAddress) => ContractFunctionInteraction;
  };
}

/** The request of `operation` at `quote`, in the shape that `relay-lib` encodes and a relayer decodes. */
export function relayRequestParams(operation: RelayL1Operation, quote: RelayQuote): RelayRequestParams {
  if (operation.calldata.length < 4) {
    throw new Error('A relayed L1 call needs a 4-byte selector.');
  }
  const { selector, args } = splitCalldata(`0x${operation.calldata.toString('hex')}`);
  return {
    target: operation.target.toString() as Address,
    selector,
    args,
    ...(operation.precondition
      ? {
          preconditionMessage: operation.precondition.message.toString(),
          ...(operation.precondition.txHash ? { preconditionMessageTx: operation.precondition.txHash } : {}),
        }
      : {}),
    gasLimit: quote.gasLimit,
    maxAztecPerGas: quote.maxAztecPerGas,
    relayTip: quote.relayTip,
    deadline: quote.deadline,
    latencyTip: quote.latencyTip,
    latencyDeadline: quote.latencyDeadline,
    salt: quote.salt.toString(),
  };
}

/**
 * Request the relay of an L1 call through the sponsor, in the smallest relay function that fits its arguments.
 * `user` pays from their allowance, so the tx needs the keys of `user` and `user` must be subscribed.
 */
export function relayL1Operation(
  sponsor: RelaySponsor,
  user: AztecAddress,
  operation: RelayL1Operation,
  quote: RelayQuote,
): ContractFunctionInteraction {
  const { args } = toRequestRelayCall(relayRequestParams(operation, quote));
  const [params, fields] = args;
  return sponsor.methods[`relay_${fields.length}_fields` as RelayMethod](user, params, fields);
}

/** Give `user` a full allowance. It works once per address, so send it only while `is_subscribed(user)` is false. */
export function relaySubscribeCall(sponsor: RelaySponsor, user: AztecAddress): ContractFunctionInteraction {
  return sponsor.methods.subscribe(user);
}

/** The request that the ledger builds for `operation`: `sponsor` is its `app`. */
export function relayRequest(sponsor: AztecAddress, operation: RelayL1Operation, quote: RelayQuote): RelayRequest {
  return toRelayRequest(sponsor, relayRequestParams(operation, quote));
}

/**
 * The id of the request: what the sponsor's relay function returns, the content of the request message to the vault
 * and `RelayLib.requestId` on L1. A wallet tracks the request by it.
 */
export function relayRequestId(sponsor: AztecAddress, operation: RelayL1Operation, quote: RelayQuote): Hex {
  return computeRequestId(relayRequest(sponsor, operation, quote));
}

/** The most AZTEC that the request takes from the user's allowance. */
export function relayRequestMaxCost(quote: Pick<RelayQuote, 'gasLimit' | 'maxAztecPerGas' | 'relayTip' | 'latencyTip'>) {
  return maxCost(quote as RelayRequest);
}

/**
 * A Broadcaster operation as a relay request. A relay has no conditions: the call runs at once and is tried again
 * after a revert, so an Immediate or a Balance operation maps as is, without its payout token. A MessageInOutbox
 * operation does not map: a relayed withdrawal names its precondition message and targets the relay's exit adapter.
 */
export function toRelayL1Operation(operation: BroadcastL1Operation): RelayL1Operation {
  if (operation.condition.kind === L1OperationConditionKind.MessageInOutbox) {
    throw new Error('A withdrawal finalization is not relayed as a Broadcaster operation.');
  }
  return { target: operation.target, calldata: operation.calldata };
}
