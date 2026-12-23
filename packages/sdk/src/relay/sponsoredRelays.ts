/**
 * Turns the L1 calls a flow wants relayed into the ClaimFPC calls that request them: each call is
 * priced at the L1 fees read now, given the latest deadline, and charged its max cost.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact, FunctionCall } from "@aztec-labs/stdlib/abi"
import { splitCalldata } from "@aztec-relay/relay-lib"
import { ensureContractRegisteredInPXE, getRelayLedgerArtifact } from "@obsidion/contracts"
import type { Address, Hex } from "viem"

import { WalletError } from "@obsidion/core/errors"
import {
  buildClaimFpcRelayCall,
  claimFpcRelayLeaf,
  ClaimFpcRelayRefusedError,
  type ClaimFpcRelayRail,
  type ClaimFpcRelayRefusal,
} from "../feePaymentMethod/claimFpc/relayCall.js"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { priceRelay, readRelayQuoteInputs, type RelayQuoteInputs } from "./relayQuote.js"
import {
  buildRelayParams,
  relayDeadline,
  type L1Call,
  type RelayRequestOptions,
} from "./relayRequest.js"

/** An L1 call a flow wants relayed, before it is priced. */
export interface PlannedRelay {
  call: L1Call
  /** The measured gas limit of this exact call. */
  gasLimit: bigint
  /** An L2-to-L1 message the call consumes, such as a burn's. The call then waits for its proof. */
  precondition?: RelayRequestOptions["precondition"]
  /** Pays the first prover of the request's checkpoint when its proof lands by the deadline. */
  latency?: RelayRequestOptions["latency"]
  /** The earlier requests of this call that expired unrun. Absent means none. */
  attempt?: number
}

/** What prices a request and dates its deadline. */
export interface RelayQuote {
  inputs: RelayQuoteInputs
  /** The timestamp of the latest L2 block, in seconds. */
  chainNow: bigint
}

/** A relay request as its sender tracks it. */
export interface RequestedRelay {
  /** Its key on the `RelayExecutor`. */
  requestId: Hex
  /** The L1 timestamp after which no relayer can run it, in seconds. */
  deadline: bigint
  /** The AZTEC it holds of the sender's allowance and of the FPC's relay balance. */
  maxCost: bigint
}

export interface SponsoredRelays {
  /** The FPC's relay calls, for the batch's `innerCalls`. */
  calls: FunctionCall[]
  /** The sum of the requests' max costs, for the batch's `charge`. */
  charge: bigint
  requests: RequestedRelay[]
}

/** Reads a quote: the L1 fees, the fee asset's price and the L2 chain's time. */
export async function readRelayQuote(
  node: Pick<AztecNode, "getL1ContractAddresses" | "getBlockData">,
  l1: Parameters<typeof readRelayQuoteInputs>[0],
): Promise<RelayQuote> {
  const [addresses, latest] = await Promise.all([
    node.getL1ContractAddresses(),
    node.getBlockData("latest"),
  ])
  if (!latest) throw new Error("the node has no L2 block to date a relay request by")
  return {
    inputs: await readRelayQuoteInputs(l1, addresses.rollupAddress.toString() as Address),
    chainNow: latest.header.globalVariables.timestamp,
  }
}

/** Each attempt after the first adds a quarter to the gas limit and a half to the relay tip: a
 *  request expires unrun when one of them was too low. */
const RETRY_GAS_STEP = 4n
const RETRY_TIP_STEP = 2n

/** `value` raised by `attempt` steps of `value / step`, up to `cap`. */
const raised = (value: bigint, attempt: number, step: bigint, cap: bigint): bigint => {
  const next = value + (value * BigInt(attempt)) / step
  return next > cap ? cap : next
}

/** The rail a request rides, on the FPC that carries it. */
export type RelaySponsor = ClaimFpcRelayRail & {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
}

/**
 * What a request for `relay` on `sponsor`'s rail offers at `quote`: the latest deadline, the L1
 * fees read now, and more gas and tip with each attempt, up to the rail's caps.
 */
export function relayRequestOptions(
  sponsor: RelaySponsor,
  quote: RelayQuote,
  relay: PlannedRelay,
): RelayRequestOptions {
  const attempt = relay.attempt ?? 0
  const price = priceRelay(quote.inputs, {
    waitsForProof: relay.precondition !== undefined,
    withLatencyTip: relay.latency !== undefined,
  })
  const { selector } = splitCalldata(relay.call.data)
  const leaf = claimFpcRelayLeaf(sponsor.policy, relay.call.to, selector)
  // A quote the rail refuses stays as quoted, so the refusal names what was too high.
  const fits = price.relayTip <= sponsor.maxRelayTip
  return {
    gasLimit: leaf
      ? raised(relay.gasLimit, attempt, RETRY_GAS_STEP, leaf.entry.max_gas_limit)
      : relay.gasLimit,
    price: fits
      ? {
          ...price,
          relayTip: raised(price.relayTip, attempt, RETRY_TIP_STEP, sponsor.maxRelayTip),
        }
      : price,
    deadline: relayDeadline(quote.chainNow),
    precondition: relay.precondition,
    latency: relay.latency,
  }
}

/**
 * The FPC calls that request `relays` on `sponsor`'s rail, priced at `quote`. Throws a
 * `ClaimFpcRelayRefusedError` when the rail refuses a request as quoted, which is when the wallet
 * waits for cheaper L1 gas.
 */
export async function planSponsoredRelays(
  sponsor: RelaySponsor,
  quote: RelayQuote,
  relays: readonly PlannedRelay[],
): Promise<SponsoredRelays> {
  const deadline = relayDeadline(quote.chainNow)
  const built = await Promise.all(
    relays.map((relay) =>
      buildClaimFpcRelayCall({
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact: sponsor.fpcArtifact,
        rail: sponsor,
        params: buildRelayParams(relay.call, relayRequestOptions(sponsor, quote, relay)),
      }),
    ),
  )
  return {
    calls: built.map(({ call }) => call),
    charge: built.reduce((sum, { charge }) => sum + charge, 0n),
    requests: built.map(({ requestId, maxCost }) => ({ requestId, deadline, maxCost })),
  }
}

/** The refusals that pass once L1 gas is cheaper. */
const PRICE_REFUSALS: ReadonlySet<ClaimFpcRelayRefusal> = new Set([
  "gasPrice",
  "priorityGasPrice",
  "relayTip",
])

/** A rail's refusal as the wallet's error: one that cheaper L1 gas lifts is `sponsorship.feesTooHigh`. */
export function relayRefusal(error: unknown): unknown {
  return error instanceof ClaimFpcRelayRefusedError && PRICE_REFUSALS.has(error.reason)
    ? new WalletError("sponsorship.feesTooHigh", error.message, { cause: error })
    : error
}

/** The quote read now, with the rail's RelayLedger registered in the PXE: the FPC's relay calls call into it. */
export async function readSponsoredRelayQuote(
  wallet: Pick<ObsidionWallet, "pxe" | "node">,
  l1: Parameters<typeof readRelayQuote>[1],
  sponsor: Pick<RelaySponsor, "policy">,
): Promise<RelayQuote> {
  const [quote] = await Promise.all([
    readRelayQuote(wallet.node, l1),
    ensureContractRegisteredInPXE(
      wallet.pxe,
      wallet.node,
      sponsor.policy.relayLedger,
      getRelayLedgerArtifact,
    ),
  ])
  return quote
}

/**
 * `planSponsoredRelays` at the fees and the chain time read now. A request the rail refuses at
 * today's L1 fees throws `sponsorship.feesTooHigh`, as a batch the FPC refuses for its fees does.
 */
export async function buildSponsoredRelays(
  wallet: Pick<ObsidionWallet, "pxe" | "node">,
  l1: Parameters<typeof readRelayQuote>[1],
  sponsor: RelaySponsor,
  relays: readonly PlannedRelay[],
): Promise<SponsoredRelays> {
  if (relays.length === 0) return { calls: [], charge: 0n, requests: [] }
  const quote = await readSponsoredRelayQuote(wallet, l1, sponsor)
  try {
    return await planSponsoredRelays(sponsor, quote, relays)
  } catch (error) {
    throw relayRefusal(error)
  }
}
