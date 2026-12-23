// What a withdrawal to an address costs and delivers, where it can land, and the web's events around its send.
import { DEFAULT_DECIMALS, PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
import { bestEffort, bestEffortSync, WalletError } from "@obsidion/core/errors"
import {
  ACTIVE_SOURCE,
  amountBucket,
  derived,
  directPayout,
  fasterIsWorthIt,
  freshAddressAvailable,
  isEtherfiCash,
  isEtherfiContact,
  lapTimer,
  routeFee,
  shownOffer,
  within,
  type Contacts,
  type EtherfiAddressVerdict,
  type ExecutorReads,
  type L1AddressActivity,
  type Loaded,
  type MultiStepExecutorReads,
  type PageChainCore,
  type PlatformTelemetry,
  type QueryEntry,
  type QueryState,
  type QuotedOffer,
  type ReadonlyStore,
  type SwapKey,
  type SwapQuote,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { withdrawalsTo } from "@obsidion/wallet-features/addressFacts"
import {
  answerFloor,
  bridgeOutDecimals,
  type BridgeOutAsk,
  type bridgeOutQueries,
} from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { bridgeFee } from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import {
  ETHERFI_RECEIVE_ASSETS,
  ETHERFI_TOP_UP_CHAINS,
} from "@obsidion/wallet-features/withdraw/etherfi"
import { withdrawalReceiveAssets } from "@obsidion/wallet-features/withdraw/withdrawAssets"
import type { FreshQuote } from "@obsidion/wallet-features/flows/withdraw/freshAddressGateway"
import { getAddress, isAddress, parseUnits, type Address } from "viem"
import type {
  WithdrawArrival,
  WithdrawCoin,
  WithdrawNetwork,
  WithdrawQuote,
  WithdrawQuoteAsk,
  WithdrawSpeedOffer,
  WithdrawTo,
} from "../protocol"

type WithdrawChain = ExecutorReads & MultiStepExecutorReads & Pick<PageChainCore, "oxideTuple">

/** The page's routes and quotes of Across, which list no chain where the profile names none. */
export type BridgeQueries = Pick<
  ReturnType<typeof bridgeOutQueries>,
  "bridgeOutQuote" | "bridgeOutRoutes"
>

/** Over a bridge's fixed fees, DAI enough for a probe that prices its escrow tip and Across fee. */
const BRIDGE_FLOOR_PROBE = 100n * 10n ** BigInt(DEFAULT_DECIMALS)

/** Whether an ether.fi Cash address credits `token` on `chainId`. */
export const etherfiAcceptsChain = (chainId: number, token: WithdrawCoin) =>
  ETHERFI_TOP_UP_CHAINS.has(chainId) && ETHERFI_RECEIVE_ASSETS.includes(token)

/** How long a quote waits on ether.fi's answer, as the web's withdraw sheet waits. */
export const ETHERFI_READ_WAIT_MS = 5_000

export interface EtherfiReads {
  /** The account's contact book, whose ether.fi rows the web saved or the person named. */
  book: Pick<Contacts, "all">
  /** The page's ether.fi verdicts, front-core's `etherfiVerdicts`, as the web's page keeps them. */
  etherfiVerdict(address: Address): QueryEntry<EtherfiAddressVerdict>
}

/** Whether the book saves `address` as an ether.fi Cash address. A book that fails to read saves none. */
export async function savedEtherfi(book: EtherfiReads["book"], address: Address) {
  const entries = await bestEffort("unknown", book.all())
  const at = address.toLowerCase()
  return !!entries?.some((e) => isEtherfiContact(e) && e.address.toLowerCase() === at)
}

/**
 * Whether `address` is an ether.fi Cash account: saved as one, as the web reads a saved contact,
 * else by ether.fi's answer. An answer that fails or takes over {@link ETHERFI_READ_WAIT_MS} says it
 * is not, as on the web.
 */
export async function isEtherfiAddress(reads: EtherfiReads, address: Address) {
  if (await savedEtherfi(reads.book, address)) return true
  const verdict = await bestEffort(
    "unknown",
    within(reads.etherfiVerdict(address).read(), "ether.fi check", { ms: ETHERFI_READ_WAIT_MS }),
  )
  return !!verdict && isEtherfiCash(verdict.kind)
}

/**
 * The coins a withdrawal can arrive as: the web's withdrawal choices less ETH, which the page sends
 * no swap escrow for, and to an ether.fi Cash address only the ones ether.fi credits.
 */
export function withdrawCoins(
  tuple: Parameters<typeof withdrawalReceiveAssets>[0],
  etherfi: boolean,
): WithdrawCoin[] {
  const offered = withdrawalReceiveAssets(tuple).flatMap((o) => (o.id === "ETH" ? [] : [o.id]))
  return etherfi ? offered.filter((coin) => ETHERFI_RECEIVE_ASSETS.includes(coin)) : offered
}

export interface WithdrawQuoteDeps {
  chain: WithdrawChain
  withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>>
  etherfi: EtherfiReads
  bridge: BridgeQueries
  /** The page's reads of an address's code, nonce and ETH on the L1. */
  activity(address: Address): QueryEntry<L1AddressActivity>
}

/** How long a quote waits on the address's L1 reads before it goes on without them. */
export const ADDRESS_READ_WAIT_MS = 5_000

/**
 * What a quote says of `address` from its L1 reads: `unused` on any deployment, and `gas`, the ETH
 * the web's gas step offers, where the deployment swaps a gas share. A contract gets neither, nor
 * does a read that fails or takes over {@link ADDRESS_READ_WAIT_MS}. The caller drops both for an
 * ether.fi Cash address.
 */
async function addressOffer(
  deps: Pick<WithdrawQuoteDeps, "activity">,
  tuple: Parameters<typeof freshAddressAvailable>[1],
  address: Address,
): Promise<Pick<Extract<WithdrawQuote, { valid: true }>, "unused" | "gas">> {
  const facts = await bestEffort(
    "unknown",
    within(deps.activity(address).read(), "address check", { ms: ADDRESS_READ_WAIT_MS }),
  )
  // A contract may refuse the ETH, which would revert the whole release.
  if (facts?.code !== false || facts.balance === undefined) return {}
  const hasEth = facts.balance > 0n
  return {
    ...(!hasEth && facts.nonce === 0 && { unused: true as const }),
    ...(freshAddressAvailable({}, tuple) && {
      gas: {
        hasEth,
        limit: parseUnits(String(PUBLIC_TX_LIMIT_USD), DEFAULT_DECIMALS).toString(),
      },
    }),
  }
}

export type RouteDeps = Pick<WithdrawQuoteDeps, "chain" | "bridge">

/** Each chain beside Ethereum the active deployment lands on, with its coins: USDC first. */
async function bridgeRoutes({ chain, bridge }: RouteDeps) {
  const { l2Token } = await chain.oxideTuple.read()
  if (!l2Token) return []
  return (await bridge.bridgeOutRoutes(l2Token).read()).map((route) => ({
    route,
    coins: route.tokens
      .map(({ symbol, label }) => ({ symbol, label: label ?? symbol }))
      .sort((a, b) => Number(b.symbol === "USDC") - Number(a.symbol === "USDC")),
  }))
}

export async function withdrawNetworks(deps: RouteDeps): Promise<WithdrawNetwork[]> {
  return (await bridgeRoutes(deps)).map(({ route, coins }) => ({
    chainId: route.chain.chainId,
    name: route.chain.name,
    coins,
  }))
}

/**
 * The ask that bridges `amount` to `chainId` as `coin`, the chain's default when absent, paying
 * `proverTip` out of the burn. A chain the deployment does not reach, or a coin it does not land
 * there, refuses.
 */
export async function bridgeAsk(
  deps: RouteDeps,
  chainId: number,
  amount: bigint,
  coin?: WithdrawCoin,
  proverTip = 0n,
) {
  const found = (await bridgeRoutes(deps)).find((r) => r.route.chain.chainId === chainId)
  if (!found) throw new WalletError("invariant", `No withdrawal lands on chain ${chainId}`)
  const { route, coins } = found
  const picked = coin ? coins.find((t) => t.symbol === coin) : coins[0]
  if (!picked) throw new WalletError("invariant", `No withdrawal lands ${coin} on chain ${chainId}`)
  const token = picked.symbol
  const ask: BridgeOutAsk = {
    provider: route.provider,
    l2Token: route.l2Token,
    chainId,
    token,
    amount,
    proverTip,
  }
  return { chain: route.chain, token, label: picked.label, ask }
}

/**
 * The fee `submitSponsoredWithdrawal` takes from a DAI withdrawal with no prover tip, as the web's
 * direct route quotes it, and the coins the address can receive. To another chain, the Across quote
 * for `amount` at `proverTip`; none until the amount is typed.
 */
export async function quoteWithdrawal(
  deps: WithdrawQuoteDeps,
  { address, chainId, amount, coin, proverTip }: WithdrawQuoteAsk,
): Promise<WithdrawQuote> {
  if (!isAddress(address)) return { valid: false }
  const firstTime = withdrawalsTo(address.toLowerCase(), deps.withdrawals.get().records) === 0
  const { chain, etherfi } = deps
  const checksummed = getAddress(address)
  const tuple = await chain.oxideTuple.read()
  if (chainId === undefined) {
    const [direct, cash, offered] = await Promise.all([
      directPayout(chain, tuple),
      isEtherfiAddress(etherfi, checksummed),
      addressOffer(deps, tuple, checksummed),
    ])
    const fee = routeFee(0n, direct).floorAtomic.toString()
    const coins = withdrawCoins(tuple, cash)
    return {
      valid: true,
      fee,
      firstTime,
      coins,
      ...(cash ? { etherfi: true as const } : offered),
    }
  }
  const atomic = amount ? parseUnits(amount, DEFAULT_DECIMALS) : 0n
  const [{ token, label, ask }, cash, direct] = await Promise.all([
    bridgeAsk(deps, chainId, atomic, coin, parseProverTip(proverTip)),
    isEtherfiAddress(etherfi, checksummed),
    directPayout(chain, tuple),
  ])
  if (cash && !etherfiAcceptsChain(chainId, token)) {
    return { valid: true, firstTime, etherfi: true as const, unsupported: true as const }
  }
  const ownFee = routeFee(0n, direct).floorAtomic
  const known = { valid: true as const, firstTime, ownFee: ownFee.toString() }
  if (!amount) return { ...known, ...(cash && { etherfi: true as const }) }
  // Under the withdrawal's own fee and the prover tip nothing reaches the escrow, so probe above
  // them to price the escrow tip and Across fee, as the web's withdraw quote does.
  const fixedFee = ownFee + ask.proverTip
  const read = (amount: bigint) => deps.bridge.bridgeOutQuote({ ...ask, amount }).read()
  let probe = atomic <= fixedFee
  // Across refuses too small an amount without naming its least, so the probe prices it.
  const answer = await read(probe ? fixedFee + BRIDGE_FLOOR_PROBE : atomic).catch((e: unknown) => {
    if (!(e instanceof WalletError && e.code === "bridge.belowFee")) throw e
    probe = true
    return read(fixedFee + BRIDGE_FLOOR_PROBE)
  })
  if (probe || !answer.quote) {
    return {
      ...known,
      ...(cash && { etherfi: true as const }),
      minimum: answerFloor(answer).toString(),
    }
  }
  const decimals = bridgeOutDecimals(token, chainId)
  return {
    ...known,
    ...(cash && { etherfi: true as const }),
    fee: bridgeFee(atomic, answer.quote, decimals).toString(),
    lands: { atomic: answer.quote.minReceived.toString(), decimals, symbol: label },
  }
}

/** The page's swap simulations, front-core's `swapQuotes`, as the web's page keeps them. */
export type SwapQuoteRead = (key: SwapKey) => QueryEntry<SwapQuote>

const sameJson = <T>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b)

/**
 * Parses a decimal base-unit `what` from the bridge, such as a prover tip. Absent or blank means 0n;
 * anything other than non-negative whole base units is refused as an invariant.
 */
export function parseBaseUnits(raw: string | undefined, what: string): bigint {
  if (raw === undefined || raw === "") return 0n
  if (!/^\d+$/.test(raw))
    throw new WalletError("invariant", `${what} must be non-negative whole base units`)
  return BigInt(raw)
}

/** A prover tip from the bridge: {@link parseBaseUnits}. */
export const parseProverTip = (raw?: string) => parseBaseUnits(raw, "proverTip")

/**
 * The session's faster withdrawal offer as the app reads it, matching front-core's `shownOffer`
 * and `fasterIsWorthIt`. Subscribing starts `offer`'s 30-second poll and unsubscribing stops it.
 */
export function fasterOfferView(
  offer: ReadonlyStore<QueryState<QuotedOffer>>,
  seconds: ReadonlyStore<number>,
): ReadonlyStore<WithdrawSpeedOffer> {
  return derived(
    [offer, seconds] as const,
    (state, now): WithdrawSpeedOffer => {
      const shown = shownOffer(state, now)
      const standardEtaSeconds = shown.offer?.standardEtaSeconds ?? shown.eta?.standardSeconds
      return {
        loading: shown.loading,
        ...(standardEtaSeconds !== undefined && { standardEtaSeconds }),
        ...(shown.offer && {
          faster: {
            proverTip: shown.offer.proverTip.toString(),
            etaSeconds: shown.offer.tippedEtaSeconds,
            settled: !fasterIsWorthIt(shown.offer),
          },
        }),
      }
    },
    sameJson,
  )
}

/**
 * The swap route a withdrawal of `amountAtomic` to `recipient` arriving as `coin` prices, on the
 * active deployment at `proverTip`, with `daiForGas` of it landing as ETH. The sheet and the
 * confirm read the same key, so the confirm commits to the quote the sheet showed while it is fresh.
 */
export const arrivalKey = (
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
  proverTip = 0n,
  daiForGas = 0n,
): SwapKey => ({
  source: ACTIVE_SOURCE,
  output: coin,
  amountAtomic,
  recipient,
  proverTip,
  daiForGas,
})

/**
 * What the withdrawal pays out in `coin`, as the web's confirm commits to its quote: the estimate,
 * with the relayer tip its swap pays and the route's floor. Undefined when the fee leaves nothing to
 * swap.
 */
export async function arrivalCommit(
  swapQuote: SwapQuoteRead,
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
  proverTip = 0n,
  daiForGas = 0n,
): Promise<FreshQuote | undefined> {
  const { fee, estimate } = await swapQuote(
    arrivalKey(recipient, amountAtomic, coin, proverTip, daiForGas),
  ).read()
  return estimate && { ...estimate, relayerTip: fee.swapRelayerTip, floorAtomic: fee.floorAtomic }
}

/** Reads what a withdrawal pays out in a coin now: `arrivalCommit` over the page's quotes. */
export type ArrivalRead = (
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
  proverTip?: bigint,
  daiForGas?: bigint,
) => Promise<FreshQuote | undefined>

/** What a withdrawal reads while the person prices it and once they confirm it. */
export interface PayoutReads {
  arrival: ArrivalRead
  /** The coins `recipient` can receive, judged by the book alone: the quote already asked ether.fi. */
  coins(recipient: Address): Promise<readonly WithdrawCoin[]>
  /** Whether `recipient` is an ether.fi Cash address, from the book or the cached ether.fi verdict. */
  etherfi(recipient: Address): Promise<boolean>
}

/** An {@link ArrivalRead} as the pay sheet shows it. A gas share burns on top of `amountAtomic`. */
export async function quoteWithdrawalArrival(
  arrival: ArrivalRead,
  {
    address,
    coin,
    proverTip,
    gas,
  }: WithdrawTo & { coin: WithdrawCoin; proverTip?: string; gas?: string },
  amountAtomic: bigint,
): Promise<WithdrawArrival> {
  if (!isAddress(address)) throw new WalletError("invariant", "the address fails its checksum")
  const daiForGas = parseBaseUnits(gas, "gas")
  const priced = await arrival(
    getAddress(address),
    amountAtomic + daiForGas,
    coin,
    parseProverTip(proverTip),
    daiForGas,
  )
  if (!priced) return null
  const { amountOut, decimals, floorAtomic } = priced
  return { atomic: amountOut.toString(), decimals, fee: floorAtomic.toString() }
}

/**
 * The swap a withdrawal arriving as `coin` commits to: none for DAI without a gas share, else the
 * page's quote for `amountAtomic` and `daiForGas` on top of it, the one the sheet showed while it is
 * fresh, as the web's confirm commits to its last quote. Refuses before any burn a coin the address
 * is not offered, and a swap the fee leaves nothing of.
 */
export async function withdrawalSwap(
  reads: Pick<PayoutReads, "arrival" | "coins">,
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
  proverTip = 0n,
  daiForGas = 0n,
): Promise<FreshQuote | undefined> {
  if (!(await reads.coins(recipient)).includes(coin))
    throw new WalletError("invariant", `the address is not offered ${coin}`)
  if (coin === "DAI" && daiForGas === 0n) return undefined
  const swap = await reads.arrival(recipient, amountAtomic + daiForGas, coin, proverTip, daiForGas)
  if (!swap) throw new WalletError("withdraw.swapFeeUnavailable", coin)
  return swap
}

/**
 * Runs `send` between the web's withdraw funnel events, as the web's withdraw screen sends them:
 * `withdraw_confirmed` as the person confirms, and `withdraw_submitted` once the burn is sent. A
 * send that fails or that the person cancels reports no submit. A report that throws stops no
 * withdrawal, and never fails one whose burn went out.
 */
export async function reportedWithdrawal(
  telemetry: Pick<PlatformTelemetry, "event">,
  now: () => number,
  send: () => Promise<WithdrawalRecord>,
  onMined?: (durationMs: number) => Promise<unknown>,
): Promise<WithdrawalRecord> {
  bestEffortSync("unknown", () => telemetry.event("withdraw_confirmed"), undefined)
  const elapsed = lapTimer(now)
  const record = await send()
  const mined = record.phase !== "submitting"
  const durationMs = elapsed()
  if (mined && onMined) void bestEffort("unknown", onMined(durationMs))
  bestEffortSync(
    "unknown",
    () =>
      telemetry.event("withdraw_submitted", {
        // Only a mined burn's duration spans the confirm to the mine.
        duration_ms: mined ? durationMs : undefined,
        amount_bucket: amountBucket(BigInt(record.rawAmount ?? 0), record.tokenDecimals),
      }),
    undefined,
  )
  return record
}
