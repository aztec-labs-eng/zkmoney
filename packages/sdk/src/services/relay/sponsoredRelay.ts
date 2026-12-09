import type { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import {
  relayL1Operation,
  relayRequestId,
  relaySubscribeCall,
  toRelayL1Operation,
  type RelayL1Operation,
  type RelayQuote,
  type RelaySponsor,
} from "@obsidion/app-client/relay_calls.js"
import type { BroadcastL1Operation } from "@obsidion/l1-contracts/l1_operation_calldata.js"
import type { Address, Hex, PublicClient } from "viem"
import {
  quoteRelay,
  readRelayPricing,
  relayFunctionOf,
  RelayNotSponsoredError,
  type RelayOperationKind,
  type RelayQuoteOptions,
  type RelayTipCaps,
} from "./relayQuote.js"

type Simulated = Pick<ContractFunctionInteraction, "simulate">

/** The slice of the RelaySponsor bindings a sponsored relay uses: its relay calls and the utilities a quote reads. */
export type RelaySponsorBindings = RelaySponsor & {
  address: AztecAddress
  methods: {
    is_subscribed: (user: AztecAddress) => Simulated
    get_max_gas_limit: (target: EthAddress, selector: number) => Simulated
    get_tip_caps: () => Simulated
  }
}

/**
 * What a flow needs to request L1 calls through a deployment's relay sponsor instead of its Broadcaster. A flow that
 * holds one relays, and a flow that holds none broadcasts.
 */
export interface SponsoredRelay {
  sponsor: RelaySponsorBindings
  /** The account whose allowance pays. The tx needs its keys, so it is in the tx's scopes. */
  user: AztecAddress
  l1Client: PublicClient
  /** The L1 rollup, which prices AZTEC in ETH. */
  rollup: Address
}

/** One L1 call to relay, and the kind that sets its gas limit and lifetime. */
export interface SponsoredRelayRequest {
  operation: RelayL1Operation
  kind: RelayOperationKind
  /** What replaces the defaults of the request's quote: a lifetime, or a latency tip. */
  quoteOptions?: Pick<RelayQuoteOptions, "ttlSeconds" | "latency">
}

/** A request as sent: a relayer runs `operation` under `quote`, and the vault knows it by `id`. */
export interface SentRelayRequest extends SponsoredRelayRequest {
  quote: RelayQuote
  id: Hex
}

/** Whether `user` holds an allowance on the sponsor. Their first relay must ride with `subscribe`. */
export async function isRelaySubscribed(
  sponsor: RelaySponsorBindings,
  user: AztecAddress,
): Promise<boolean> {
  // `from: user` scopes the utility's note view to the allowance's owner.
  return Boolean((await sponsor.methods.is_subscribed(user).simulate({ from: user })).result)
}

async function readTipCaps(relay: SponsoredRelay): Promise<RelayTipCaps> {
  const { result } = await relay.sponsor.methods.get_tip_caps().simulate({ from: relay.user })
  const caps = result as { max_relay_tip: bigint; max_latency_tip: bigint }
  return { maxRelayTip: BigInt(caps.max_relay_tip), maxLatencyTip: BigInt(caps.max_latency_tip) }
}

async function readMaxGasLimit(
  relay: SponsoredRelay,
  fn: { target: EthAddress; selector: number },
): Promise<bigint> {
  const { result } = await relay.sponsor.methods
    .get_max_gas_limit(fn.target, fn.selector)
    .simulate({ from: relay.user })
  const limit = BigInt(result as bigint | number)
  if (limit === 0n) throw new RelayNotSponsoredError(fn.target.toString(), fn.selector)
  return limit
}

/**
 * The calls that request the relay of `requests` through the sponsor, for one L2 tx: `subscribe` first when the user
 * holds no allowance, then one relay call per request, in order. Every request is quoted at the same L1 block.
 *
 * Throws {@link RelayNotSponsoredError} when the sponsor lists no gas limit for a request's L1 function. It does not
 * check that the allowance covers the requests: the sponsor does, and a tx over the allowance fails in simulation.
 */
export async function sponsoredRelayInteractions(
  relay: SponsoredRelay,
  requests: readonly SponsoredRelayRequest[],
): Promise<{ interactions: ContractFunctionInteraction[]; requests: SentRelayRequest[] }> {
  if (!requests.length) return { interactions: [], requests: [] }
  const functions = requests.map(({ operation }) => relayFunctionOf(operation))
  const limits = new Map<string, Promise<bigint>>()
  const limitOf = (fn: (typeof functions)[number]) => {
    const key = `${fn.target.toString()}:${fn.selector}`
    if (!limits.has(key)) limits.set(key, readMaxGasLimit(relay, fn))
    return limits.get(key)!
  }
  const [pricing, tipCaps, subscribed, maxGasLimits] = await Promise.all([
    readRelayPricing(relay.l1Client, relay.rollup),
    readTipCaps(relay),
    isRelaySubscribed(relay.sponsor, relay.user),
    Promise.all(functions.map(limitOf)),
  ])
  const sent = requests.map((request, i) => {
    const quote = quoteRelay(
      request.kind,
      pricing,
      { maxGasLimit: maxGasLimits[i]!, tipCaps },
      { ...request.quoteOptions, calldataBytes: request.operation.calldata.length },
    )
    const id = relayRequestId(relay.sponsor.address, request.operation, quote)
    return { ...request, quote, id }
  })
  return {
    interactions: [
      ...(subscribed ? [] : [relaySubscribeCall(relay.sponsor, relay.user)]),
      ...sent.map(({ operation, quote }) =>
        relayL1Operation(relay.sponsor, relay.user, operation, quote),
      ),
    ],
    requests: sent,
  }
}

/**
 * How a flow publishes an L1 operation that runs at once: through the relay sponsor when the deployment has one,
 * otherwise as `broadcast`, the Broadcaster call of the same operation.
 */
export async function immediateOperationInteractions(
  relay: SponsoredRelay | undefined,
  operation: BroadcastL1Operation,
  kind: RelayOperationKind,
  broadcast: (operation: BroadcastL1Operation) => ContractFunctionInteraction,
): Promise<ContractFunctionInteraction[]> {
  if (!relay) return [broadcast(operation)]
  const { interactions } = await sponsoredRelayInteractions(relay, [
    { operation: toRelayL1Operation(operation), kind },
  ])
  return interactions
}
