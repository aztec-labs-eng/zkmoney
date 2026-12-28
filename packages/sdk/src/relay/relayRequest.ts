/**
 * Builds a relay request from an L1 call, and identifies it on L1.
 *
 * The encoding is aztec-relay's (`@aztec-relay/relay-lib`), which its relayers and contracts share.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { TxHash } from "@aztec-labs/stdlib/tx"
import {
  computeRequestId,
  maxCost,
  splitCalldata,
  toRelayRequest,
  type RelayRequest,
  type RelayRequestParams,
} from "@aztec-relay/relay-lib"
import type { L1Call } from "@obsidion/l1-contracts/l1_call.js"
import type { Hex } from "viem"

import type { RelayPrice } from "./relayQuote.js"

/** The ledger refuses a deadline further than this past the tx's anchor block, in seconds. */
export const RELAY_MAX_LIFETIME_S = 86_400n
/** How far the tx's anchor block may trail the chain time a deadline was computed from. */
export const RELAY_DEADLINE_MARGIN_S = 600n

/** The latest deadline a request built at `chainNow` can carry on a rail that lets it live for
 *  `lifetime`. `chainNow` is the timestamp of the latest L2 block, in seconds, and not the device's
 *  clock, which the ledger never sees. */
export function relayDeadline(chainNow: bigint, lifetime = RELAY_MAX_LIFETIME_S): bigint {
  return chainNow + lifetime - RELAY_DEADLINE_MARGIN_S
}

export type { L1Call }

export interface RelayRequestOptions {
  /** The gas limit of the call: the measured gas of this exact call, plus its margin. */
  gasLimit: bigint
  price: RelayPrice
  /** The L1 timestamp after which the call cannot run. See `relayDeadline`. */
  deadline: bigint
  /** Pays the first prover of the request's checkpoint when its proof lands by `deadline`. */
  latency?: { tip: bigint; deadline: bigint }
  /** An L2-to-L1 message that the call consumes, such as a burn's. The call then waits for its
   *  proof. `tx` is the tx that sent it, when that is not the request's own. */
  precondition?: { message: Hex; tx?: TxHash }
  /** Tells apart two requests that are otherwise equal: a field, as 32 bytes. Random when absent. */
  salt?: Hex
}

/** The request of `call`, ready for `buildClaimFpcRelayCall`. */
export function buildRelayParams(call: L1Call, opts: RelayRequestOptions): RelayRequestParams {
  const { selector, args } = splitCalldata(call.data)
  return {
    target: call.to,
    selector,
    args,
    preconditionMessage: opts.precondition?.message,
    preconditionMessageTx: opts.precondition?.tx,
    gasLimit: opts.gasLimit,
    maxAztecPerGas: opts.price.maxAztecPerGas,
    maxPriorityAztecPerGas: opts.price.maxPriorityAztecPerGas,
    relayTip: opts.price.relayTip,
    deadline: opts.deadline,
    latencyTip: opts.latency?.tip ?? 0n,
    latencyDeadline: opts.latency?.deadline ?? 0n,
    salt: opts.salt ?? Fr.random().toString(),
  }
}

/** A request as L1 sees it, with what it can cost its app and the id that names it there. */
export interface IdentifiedRelayRequest {
  request: RelayRequest
  /** The content of its L2-to-L1 message, and its key on the `RelayExecutor`. */
  requestId: Hex
  /** The most the ledger debits the app for it, in AZTEC base units. */
  maxCost: bigint
}

export function identifyRelayRequest(
  app: AztecAddress,
  params: RelayRequestParams,
): IdentifiedRelayRequest {
  const request = toRelayRequest(app, params)
  return { request, requestId: computeRequestId(request), maxCost: maxCost(request) }
}
