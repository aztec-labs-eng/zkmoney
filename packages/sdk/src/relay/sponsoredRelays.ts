/**
 * Turns the L1 calls a flow wants relayed into the ClaimFPC calls that request them: each call is
 * priced at the L1 fees read now, given its rail's deadline, and charged its max cost.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import { ensureContractRegisteredInPXE, getRelayLedgerArtifact } from "@obsidion/contracts"
import { zeroAddress, zeroHash, type Address, type Hex } from "viem"

import { WalletError } from "@obsidion/core/errors"
import type { ClaimFpcRail } from "../feePaymentMethod/claimFpc/claimFpcConfig.js"
import { RAIL_REGISTERED } from "../feePaymentMethod/claimFpc/rails.js"
import {
  buildClaimFpcRelayCall,
  ClaimFpcRelayRefusedError,
  type ClaimFpcRelayRefusal,
} from "../feePaymentMethod/claimFpc/relayCall.js"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import type { DeployedClaimFpc } from "../services/claimFpc/claimSponsor.js"
import {
  lowestPrice,
  priceRelay,
  readRelayQuoteInputs,
  relayerPrice,
  type RelayQuoteInputs,
} from "./relayQuote.js"
import {
  buildRelayParams,
  identifyRelayRequest,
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
  /** The requests made for this call before it. Absent means none. */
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
/** How many attempts raise the offer: a call that still fails then lacks neither gas nor tip. */
const MAX_RAISES = 4

/** `value` raised by `attempt` steps of `value / step`, at most `MAX_RAISES`. */
const raised = (value: bigint, attempt: number, step: bigint): bigint =>
  value + (value * BigInt(Math.min(attempt, MAX_RAISES))) / step

const min = (a: bigint, b: bigint): bigint => (a < b ? a : b)

/** `offer` lowered to `cap`, unless the cap is below `least`: the rail then refuses it as offered. */
const fitted = (offer: bigint, least: bigint, cap: bigint): bigint =>
  least <= cap ? min(offer, cap) : offer

/** The rail a request rides, on the FPC that carries it. */
export type RelaySponsor = ClaimFpcRail & DeployedClaimFpc

/** How long a registered user's request can run, in seconds. The wallet repeats it once it expired. */
export const REGISTERED_REQUEST_LIFETIME_S = 7_200n

/**
 * The deadline of a request made at `chainNow` on `sponsor`'s rail. Only a registered user's is
 * shorter than the rail allows: nothing repeats a voucher's request, and an expired one's cost
 * never returns to an allowance, which on the other rails takes days to refill.
 */
export function requestDeadline(
  sponsor: Pick<ClaimFpcRail, "name" | "maxRelayLifetime">,
  chainNow: bigint,
): bigint {
  const latest = relayDeadline(chainNow, sponsor.maxRelayLifetime)
  return sponsor.name === RAIL_REGISTERED
    ? min(latest, chainNow + REGISTERED_REQUEST_LIFETIME_S)
    : latest
}

/** Room for a sponsored batch's own L2 fee, in AZTEC base units: mainnet's is 2 to 4 AZTEC. */
export const BATCH_FEE_ROOM = 5n * 10n ** 18n

/** What a request offers a relayer. */
type RelayOffer = Pick<RelayRequestOptions, "gasLimit" | "price">

/** The steps in which an offer comes down to the lowest. */
const OFFER_STEPS = 20n

/** The first offer that `pays` on the way from `full` down to `lowest`, or `lowest` where none does. */
function affordable(
  full: RelayOffer,
  lowest: RelayOffer,
  pays: (offer: RelayOffer) => boolean,
): RelayOffer {
  for (let step = OFFER_STEPS; step > 0n; step--) {
    const between = (low: bigint, high: bigint) => low + ((high - low) * step) / OFFER_STEPS
    const offer = {
      gasLimit: between(lowest.gasLimit, full.gasLimit),
      price: {
        ...full.price,
        maxAztecPerGas: between(lowest.price.maxAztecPerGas, full.price.maxAztecPerGas),
        relayTip: between(lowest.price.relayTip, full.price.relayTip),
      },
    }
    if (pays(offer)) return offer
  }
  return lowest
}

/**
 * What a request for `relay` on `sponsor`'s rail offers at `quote`: the rail's deadline, the L1
 * fees read now with room to rise up to the rail's caps, and more gas and tip with each attempt.
 *
 * An offer that costs more than a batch can pay from `spendable` gives up that room and the raises
 * until it fits. One that never fits keeps its lowest terms, which the allowance then refuses.
 *
 * The offer is public on L1. `spendable` is the rail's whole allowance, the same for every user,
 * unless the request may show what this user has left (PI-2, PI-3).
 */
export function relayRequestOptions(
  sponsor: RelaySponsor,
  quote: RelayQuote,
  relay: PlannedRelay,
  spendable = sponsor.allowance,
): RelayRequestOptions {
  const attempt = relay.attempt ?? 0
  const withLatencyTip = relay.latency !== undefined
  const waitsForProof = relay.precondition !== undefined
  const price = priceRelay(quote.inputs, { waitsForProof, withLatencyTip })
  const least = relayerPrice(quote.inputs, { withLatencyTip })
  const full: RelayOffer = {
    gasLimit: raised(relay.gasLimit, attempt, RETRY_GAS_STEP),
    price: {
      maxAztecPerGas: fitted(price.maxAztecPerGas, least.maxAztecPerGas, sponsor.maxAztecPerGas),
      maxPriorityAztecPerGas: fitted(
        price.maxPriorityAztecPerGas,
        least.maxPriorityAztecPerGas,
        sponsor.maxPriorityAztecPerGas,
      ),
      relayTip: fitted(
        raised(price.relayTip, attempt, RETRY_TIP_STEP),
        least.relayTip,
        sponsor.maxRelayTip,
      ),
    },
  }
  const floor = lowestPrice(quote.inputs, { withLatencyTip })
  const lowest: RelayOffer = {
    gasLimit: relay.gasLimit,
    price: {
      ...full.price,
      maxAztecPerGas: min(full.price.maxAztecPerGas, floor.maxAztecPerGas),
      relayTip: min(full.price.relayTip, floor.relayTip),
    },
  }
  const deadline = requestDeadline(sponsor, quote.chainNow)
  const terms = {
    deadline,
    precondition: relay.precondition,
    // The FPC refuses a tip that is due after the request's own deadline.
    latency: relay.latency && {
      ...relay.latency,
      deadline: min(relay.latency.deadline, deadline),
    },
  }
  const pays = (offer: RelayOffer): boolean => {
    const params = buildRelayParams(relay.call, { ...offer, ...terms, salt: zeroHash })
    const { maxCost } = identifyRelayRequest(AztecAddress.ZERO, params)
    return maxCost + BATCH_FEE_ROOM <= spendable
  }
  return { ...affordable(full, lowest, pays), ...terms }
}

/**
 * The FPC calls that request `relays` on `sponsor`'s rail, priced at `quote`, each at a cost that
 * `spendable` pays for alone where a relayer would still run it. Throws a
 * `ClaimFpcRelayRefusedError` when the rail refuses a request as quoted, which is when the wallet
 * waits for cheaper L1 gas.
 */
export async function planSponsoredRelays(
  sponsor: RelaySponsor,
  quote: RelayQuote,
  relays: readonly PlannedRelay[],
  spendable = sponsor.allowance,
): Promise<SponsoredRelays> {
  const deadline = requestDeadline(sponsor, quote.chainNow)
  const built = await Promise.all(
    relays.map((relay) =>
      buildClaimFpcRelayCall({
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact: sponsor.fpcArtifact,
        rail: sponsor,
        params: buildRelayParams(relay.call, relayRequestOptions(sponsor, quote, relay, spendable)),
      }),
    ),
  )
  return {
    calls: built.map(({ call }) => call),
    charge: built.reduce((sum, { charge }) => sum + charge, 0n),
    requests: built.map(({ requestId, maxCost }) => ({ requestId, deadline, maxCost })),
  }
}

/**
 * The most a batch with one request will charge the allowance at `quote`, for a flow that checks
 * the allowance before it can build the call: a twentieth covers the call's args.
 */
export function estimateRelayCharge(
  quote: RelayQuote,
  {
    gasLimit,
    waitsForProof,
    latencyTip,
  }: { gasLimit: bigint; waitsForProof: boolean; latencyTip?: bigint },
): bigint {
  const call = { to: zeroAddress, data: "0x00000000" } as const
  const deadline = relayDeadline(quote.chainNow)
  const withLatencyTip = latencyTip !== undefined
  const params = buildRelayParams(call, {
    gasLimit,
    price: priceRelay(quote.inputs, { waitsForProof, withLatencyTip }),
    deadline,
    precondition: waitsForProof ? { message: zeroHash } : undefined,
    latency: withLatencyTip ? { tip: latencyTip, deadline } : undefined,
    salt: zeroHash,
  })
  const { maxCost } = identifyRelayRequest(AztecAddress.ZERO, params)
  return maxCost + maxCost / 20n + BATCH_FEE_ROOM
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

/** Registers the FPC's RelayLedger in the PXE: the FPC's relay calls call into it. */
export async function registerRelayLedger(
  wallet: Pick<ObsidionWallet, "pxe" | "node">,
  sponsor: Pick<RelaySponsor, "config">,
): Promise<void> {
  const { relay_ledger } = sponsor.config
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, relay_ledger, getRelayLedgerArtifact)
}

/** The quote read now, with the FPC's RelayLedger registered in the PXE. */
export async function readSponsoredRelayQuote(
  wallet: Pick<ObsidionWallet, "pxe" | "node">,
  l1: Parameters<typeof readRelayQuote>[1],
  sponsor: Pick<RelaySponsor, "config">,
): Promise<RelayQuote> {
  const [quote] = await Promise.all([
    readRelayQuote(wallet.node, l1),
    registerRelayLedger(wallet, sponsor),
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
  spendable = sponsor.allowance,
): Promise<SponsoredRelays> {
  if (relays.length === 0) return { calls: [], charge: 0n, requests: [] }
  const quote = await readSponsoredRelayQuote(wallet, l1, sponsor)
  try {
    return await planSponsoredRelays(sponsor, quote, relays, spendable)
  } catch (error) {
    throw relayRefusal(error)
  }
}
