import type { Address, Hex, PublicClient } from "viem"
import {
  sipaGenerationOf,
  type OxideDeploymentTable,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  BATCH_FEE_ROOM,
  RAIL_REGISTRATION,
  buildSponsoredRelays,
  isIntentDeployArgs,
  planSipaSweeps,
  readRelayReceipts,
  readTokenBalanceAt,
  relayClock,
  type ClaimSponsorContext,
  type SipaSweepDeployArgs,
  type SipaSweepParams,
  type SponsoredRelays,
} from "@obsidion/sdk"
import {
  assertAllowancePays,
  coveredRelays,
  spendableNow,
} from "../../core/sponsorship/allowanceState"
import type { ChainFacts } from "../../oxide/chainFacts"
import { depositTokenRoutes } from "../../oxide/depositTokenRoutes"
import { WalletError } from "../errors"
import { relayQuoteReads, type PageChainConfig, type PageChainCore } from "../page/pageChain"
import { requireTupleField } from "../registration/registrationFacts"
import { batchAllowance, type BatchSigner } from "../sponsorship/batchAllowance"
import { relaysOwed, type BroadcastRelay } from "./broadcastRelays"

/**
 * Every token a SIPA of `table` accepts for `intent`: each needs its own sweep. A relayer runs a
 * request's call as it is, so a token no request names stays at the address. A registration or
 * metadata update settles on the fee token's row alone.
 */
export function sipaSweepTokens(
  table: OxideDeploymentTable,
  chainId: number | bigint,
  intent: SipaIntentName,
): Address[] {
  const accepted = depositTokenRoutes(table, chainId, intent)
  if (!accepted.length) {
    throw new WalletError(
      "config.invalid",
      `The forwarding table routes no ${intent} sweep of any token`,
    )
  }
  return accepted.map(({ token }) => token)
}

/**
 * The tokens a SIPA needs a sweep of for `intent`: every one the table it commits to accepts. A per-type factory pins
 * its table. A legacy SIPA commits to no table and sweeps `legacyToken` alone.
 */
export async function getSipaSweepTokens(
  page: {
    config: Pick<PageChainConfig, "l1ChainId">
    chain: Pick<ChainFacts, "sipaDeploymentTable">
  },
  tuple: OxideEnvTuple,
  sipaArgs: SipaSweepDeployArgs,
  intent: SipaIntentName,
  legacyToken: string,
  /** The SIPA's factory, when it is an earlier set's. */
  sipaFactory?: string,
): Promise<Address[]> {
  if ("recoveryAddress" in sipaArgs) return [legacyToken as Address]
  const forwardingTable = isIntentDeployArgs(sipaArgs)
    ? sipaArgs.forwardingTable
    : sipaFactory
    ? sipaGenerationOf(tuple, { sipaFactory })?.forwardingTable
    : tuple.forwardingTable
  if (!forwardingTable) {
    throw new WalletError("config.invalid", "the SIPA's set publishes no forwarding table")
  }
  const table = await page.chain.sipaDeploymentTable(forwardingTable).read()
  return sipaSweepTokens(table, page.config.l1ChainId, intent)
}

/**
 * The tokens `sipa` holds. A relayer runs a sweep as soon as it sees it, so a broadcast carries one
 * only for funds that have arrived.
 */
export async function heldSipaSweepTokens(
  l1: PublicClient,
  sipa: Address,
  tokens: readonly Address[],
): Promise<Address[]> {
  const balances = await Promise.all(
    tokens.map((token) => readTokenBalanceAt(l1, token, sipa, "latest")),
  )
  return tokens.filter((_, i) => balances[i]! > 0n)
}

/** A token an address holds that needs a sweep request: the one after `attempt` unrun ones. */
export interface OwedSweep {
  token: Address
  attempt: number
}

/** What L1 says of relay requests. */
export interface RelaysRead {
  /** Whether a relayer has run the request. */
  ran(requestId: Hex): boolean
  /** The time to judge the others' deadlines at, in ms. */
  now: number
}

/**
 * Reads `relays` on L1: their receipts in one read, and L1's time once one that did not run looks
 * expired at `now`, the device's.
 */
export async function readRelays(
  l1: PublicClient,
  tuple: OxideEnvTuple,
  relays: readonly BroadcastRelay[] = [],
  now: number,
): Promise<RelaysRead> {
  const receipts = await readRelayReceipts(
    l1,
    requireTupleField(tuple, "relayExecutor") as Address,
    relays.map((relay) => relay.requestId),
  )
  const ran = new Set(relays.flatMap(({ requestId }, i) => (receipts[i] ? [requestId] : [])))
  const unrun = relays.filter(({ requestId }) => !ran.has(requestId))
  return { ran: (requestId) => ran.has(requestId), now: await relayClock(l1, unrun, now) }
}

/** The tokens of `tokens` that `sipa` holds and that `owed` says need a request beside `relays`. */
export async function sipaSweepsOwed(
  page: { chain: { l1Client(): PublicClient }; now(): number },
  tuple: OxideEnvTuple,
  sipa: Address,
  tokens: readonly Address[],
  relays: readonly BroadcastRelay[] | undefined,
  owed = relaysOwed,
): Promise<OwedSweep[]> {
  const l1 = page.chain.l1Client()
  const [held, { ran, now }] = await Promise.all([
    heldSipaSweepTokens(l1, sipa, tokens),
    readRelays(l1, tuple, relays, page.now()),
  ])
  return owed(relays, held, ran, now)
}

/** One batch's sweep requests, as the batch carries them and as the address's job keeps them. */
export interface RequestedSweeps extends Pick<SponsoredRelays, "calls" | "charge"> {
  /** The tokens the requests sweep. One left out waits for the address's next broadcast. */
  tokens: Address[]
  relays: BroadcastRelay[]
}

/**
 * Prices and builds a sweep request for each token of `owed` that the batch has room for and that
 * what is left of the allowance on `sponsor`'s rail covers. Throws as `assertAllowancePays` does
 * where it covers none.
 *
 * Only a sign-up's price is lowered to fit what is left. Its requests all sweep one address, so the
 * price links nothing new (PI-2), and its allowance takes a month to refill.
 */
export async function requestSipaSweeps(
  page: { chain: Pick<PageChainCore, "l1Client" | "claimBaseFee">; now(): number },
  signer: BatchSigner,
  sponsor: ClaimSponsorContext,
  sweep: Omit<SipaSweepParams, "tokens">,
  owed: readonly OwedSweep[],
): Promise<RequestedSweeps> {
  const plan = planSipaSweeps({ ...sweep, tokens: owed.map(({ token }) => token) })
  if (plan.relays.length === 0) return { calls: [], charge: 0n, tokens: [], relays: [] }
  const allowance = await batchAllowance(signer, sponsor)
  const priced = await buildSponsoredRelays(
    signer.wallet,
    relayQuoteReads(page.chain),
    sponsor,
    plan.relays.map((relay, i) => ({ ...relay, attempt: owed[i]!.attempt })),
    sponsor.name === RAIL_REGISTRATION ? spendableNow(allowance) : undefined,
  )
  const { calls, charge, requests, kept } = coveredRelays(allowance, priced)
  if (kept.length === 0) {
    const least = priced.requests.map(({ maxCost }) => maxCost).reduce((a, b) => (a < b ? a : b))
    assertAllowancePays(allowance, least + BATCH_FEE_ROOM)
  }
  return {
    calls,
    charge,
    tokens: kept.map((i) => plan.tokens[i]!),
    relays: requests.map(({ requestId, deadline }, i) => ({
      token: plan.tokens[kept[i]!]!.toLowerCase() as Address,
      requestId,
      deadline: Number(deadline),
      attempt: owed[kept[i]!]!.attempt,
    })),
  }
}
