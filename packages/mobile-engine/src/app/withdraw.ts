// What a withdrawal to an address costs and delivers, and the web's events around its send.
import { bestEffort, bestEffortSync, WalletError } from "@obsidion/core/errors"
import {
  ACTIVE_SOURCE,
  amountBucket,
  derived,
  fasterIsWorthIt,
  isEtherfiCash,
  isEtherfiContact,
  lapTimer,
  routeFee,
  shownOffer,
  withdrawalExecutor,
  within,
  type Contacts,
  type EtherfiAddressVerdict,
  type ExecutorReads,
  type Loaded,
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
import { withdrawalsTo } from "@obsidion/wallet-features/withdraw/addressFacts"
import { ETHERFI_RECEIVE_ASSETS } from "@obsidion/wallet-features/withdraw/etherfi"
import { withdrawalReceiveAssets } from "@obsidion/wallet-features/withdraw/withdrawAssets"
import type { SwapCommit } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { getAddress, isAddress, type Address } from "viem"
import type {
  WithdrawArrival,
  WithdrawCoin,
  WithdrawQuote,
  WithdrawSpeedOffer,
  WithdrawTo,
} from "../protocol"

type WithdrawChain = ExecutorReads & Pick<PageChainCore, "oxideTuple">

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
}

/**
 * The fee `submitSponsoredWithdrawal` takes with no prover tip, as the web's direct route quotes it,
 * and the coins the address can receive.
 */
export async function quoteWithdrawal(
  { chain, withdrawals, etherfi }: WithdrawQuoteDeps,
  { address }: WithdrawTo,
): Promise<WithdrawQuote> {
  if (!isAddress(address)) return { valid: false }
  const firstTime = withdrawalsTo(address.toLowerCase(), withdrawals.get().records) === 0
  const tuple = await chain.oxideTuple.read()
  const [executor, cash] = await Promise.all([
    withdrawalExecutor(chain, tuple, "stablecoin"),
    isEtherfiAddress(etherfi, getAddress(address)),
  ])
  const fee = routeFee(0n, executor).floorAtomic.toString()
  const coins = withdrawCoins(tuple, cash)
  return { valid: true, fee, firstTime, coins, ...(cash && { etherfi: true as const }) }
}

/** The page's swap simulations, front-core's `swapQuotes`, as the web's page keeps them. */
export type SwapQuoteRead = (key: SwapKey) => QueryEntry<SwapQuote>

const sameJson = <T>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b)

/**
 * Parses a decimal base-unit prover tip from the bridge. Absent or blank means 0n; anything other
 * than non-negative whole base units is refused as an invariant.
 */
export function parseProverTip(raw?: string): bigint {
  if (raw === undefined || raw === "") return 0n
  if (!/^\d+$/.test(raw))
    throw new WalletError("invariant", "proverTip must be non-negative whole base units")
  return BigInt(raw)
}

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
 * active deployment at `proverTip` with no gas share. The sheet and the confirm read the same
 * key, so the confirm commits to the quote the sheet showed while it is fresh.
 */
export const arrivalKey = (
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
  proverTip = 0n,
): SwapKey => ({
  source: ACTIVE_SOURCE,
  output: coin,
  amountAtomic,
  recipient,
  proverTip,
  daiForGas: 0n,
})

/**
 * What the withdrawal pays out in `coin`, as the web's confirm commits to its quote: the estimate,
 * with the relayer tip its swap pays. Undefined when the fee leaves nothing to swap.
 */
export async function arrivalCommit(
  swapQuote: SwapQuoteRead,
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
  proverTip = 0n,
): Promise<SwapCommit | undefined> {
  const { fee, estimate } = await swapQuote(
    arrivalKey(recipient, amountAtomic, coin, proverTip),
  ).read()
  return estimate && { ...estimate, relayerTip: fee.swapRelayerTip }
}

/** Reads what a withdrawal pays out in a coin now: `arrivalCommit` over the page's quotes. */
export type ArrivalRead = (
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
  proverTip?: bigint,
) => Promise<SwapCommit | undefined>

/** What a withdrawal reads while the person prices it and once they confirm it. */
export interface PayoutReads {
  arrival: ArrivalRead
  /** The coins `recipient` can receive, judged by the book alone: the quote already asked ether.fi. */
  coins(recipient: Address): Promise<readonly WithdrawCoin[]>
}

/** An {@link ArrivalRead} as the pay sheet shows it. */
export async function quoteWithdrawalArrival(
  arrival: ArrivalRead,
  { address, coin, proverTip }: WithdrawTo & { coin: WithdrawCoin; proverTip?: string },
  amountAtomic: bigint,
): Promise<WithdrawArrival> {
  if (!isAddress(address)) throw new WalletError("invariant", "the address fails its checksum")
  const commit = await arrival(getAddress(address), amountAtomic, coin, parseProverTip(proverTip))
  return commit ? { atomic: commit.amountOut.toString(), decimals: commit.decimals } : null
}

/**
 * The swap a withdrawal arriving as `coin` commits to: none for DAI, else the page's quote, the one
 * the sheet showed while it is fresh, as the web's confirm commits to its last quote. Refuses before any burn a coin the
 * address is not offered, and a swap the fee leaves nothing of.
 */
export async function withdrawalSwap(
  reads: PayoutReads,
  recipient: Address,
  amountAtomic: bigint,
  coin: WithdrawCoin,
  proverTip = 0n,
): Promise<SwapCommit | undefined> {
  if (!(await reads.coins(recipient)).includes(coin))
    throw new WalletError("invariant", `the address is not offered ${coin}`)
  if (coin === "DAI") return undefined
  const swap = await reads.arrival(recipient, amountAtomic, coin, proverTip)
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
