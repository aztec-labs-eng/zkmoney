/**
 * Gold for the browser: the pinned deployment's gold bridge, the price its feature's `GoldUsdPrice` reads, and a
 * withdrawal to an Ethereum address through `runBurn`. A deposit is an ordinary SIPA deposit of the gold token, which
 * every deposit address accepts.
 */
import {
  assertGoldPricePortal,
  goldUsdValuation,
  resolveGold,
  withdrawalLimits,
  type GoldDeployment,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import {
  nextOperationId,
  quoteGoldReleaseTip,
  readGoldPricePortal,
  readGoldUsdPrice,
  type GoldUsdPriceRead,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import { useSyncExternalStore } from "react"
import type { Address } from "viem"
import { getConfig, type WebWalletConfig } from "../../config/env"
import {
  ASSET_TUPLE_TIMEOUT_MS,
  getOxideDeployment,
  l1PublicClient,
  oxideProfileKey,
  requireTupleField,
} from "../../config/oxideTuple"
import { createExternalState } from "../../lib/externalState"
import { withTimeout } from "../../lib/withTimeout"
import { tokenAmountFigure } from "../../ui/format"
import { withdrawalLimitRefusal } from "../limits/withdrawalLimit"
import { runOperation } from "../operations/operations"
import { teeSignerOfToken, txAmountCap } from "../token/oxideToken"
import { l2TokenService } from "../token/l2TokenService"
import {
  burnContext,
  runSponsoredBurn,
  type RescanToken,
  type WithdrawDeps,
  type WithdrawStage,
} from "../withdraw/withdrawGateway"
import { withdrawalExecutorFee } from "../withdraw/withdrawalFee"
import { tokenMetadata } from "../deposit/loadDepositFacts"

const goldAvailable = createExternalState(false)

let goldCached: { key: string; gold: Promise<GoldDeployment | undefined> } | undefined

/**
 * Gold on the pinned deployment; undefined where the deployment lists no gold feature. Its price must price the gold
 * bridge's Portal, or Gold stays hidden. Read once per profile; a failed read is not sticky.
 */
export function getGold(config: WebWalletConfig): Promise<GoldDeployment | undefined> {
  const key = oxideProfileKey(config)
  if (goldCached?.key !== key) {
    const read = async () => {
      const { deployment } = await getOxideDeployment(config)
      const gold = resolveGold(deployment)
      if (!gold) return undefined
      assertGoldPricePortal(gold, await readGoldPricePortal(l1PublicClient(config), gold.price))
      return gold
    }
    const gold = withTimeout(read(), ASSET_TUPLE_TIMEOUT_MS)
    goldCached = { key, gold }
    gold.then(
      (found) => goldAvailable.set(!!found),
      () => {
        if (goldCached?.gold === gold) goldCached = undefined
      },
    )
  }
  return goldCached.gold
}

async function requireGold(): Promise<GoldDeployment> {
  const gold = await getGold(getConfig())
  if (!gold) throw new Error("Gold isn't available on this network.")
  return gold
}

/** Whether the pinned deployment has Gold: what shows the Gold surfaces. */
export const useGoldAvailable = (): boolean =>
  useSyncExternalStore(goldAvailable.subscribe, goldAvailable.get)

/** How long one price read answers for; Home and the Gold screen read together. */
const PRICE_TTL_MS = 5_000

let lastPrice: { at: number; key: string; value: Promise<GoldUsdPriceRead> } | undefined

/** One whole gold token's USD price. Throws while the feed is stale, as at a long market close. */
export function readGoldPrice(config: WebWalletConfig = getConfig()): Promise<GoldUsdPriceRead> {
  const key = oxideProfileKey(config)
  const now = Date.now()
  if (lastPrice?.key === key && now - lastPrice.at < PRICE_TTL_MS) return lastPrice.value
  const value = getGold(config).then((gold) => {
    if (!gold) throw new Error("Gold isn't available on this network.")
    return readGoldUsdPrice(l1PublicClient(config), gold.price)
  })
  lastPrice = { at: now, key, value }
  value.catch(() => {
    if (lastPrice?.value === value) lastPrice = undefined
  })
  return value
}

/** The gold token's service. A burn of it needs the co-signer of the gold Portal's domain. */
async function goldTokenService(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
  gold: GoldDeployment,
): Promise<TokenService> {
  return l2TokenService(wallet, account, gold.tuple.l2Token)
}

/**
 * The gold token for the wallet's sync and the withdrawal rescan, with its deployment: the sync reads its balance
 * beside Main's, and a fresh device rebuilds its withdrawals from its burns. Undefined where there is no Gold.
 */
export async function goldRescanToken(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
): Promise<(RescanToken & { tokenService: TokenService }) | undefined> {
  const gold = await getGold(getConfig())
  if (!gold) return undefined
  return {
    tokenService: await goldTokenService(wallet, account, gold),
    tuple: gold.tuple,
    label: "Gold",
  }
}

/** What a gold withdrawal of `amount` costs and delivers, in the token's base units. */
export interface GoldWithdrawalQuote {
  amount: bigint
  /** The executor's fee, which the bridge's fee beneficiary receives. */
  withdrawalFee: bigint
  /** What the release pays the relayer, priced at the gold price. */
  relayerTip: bigint
  /** What reaches the recipient on Ethereum. */
  net: bigint
  usdPerToken: bigint
}

/** Thrown when a withdrawal of gold cannot cover its fee and tip. */
export class GoldWithdrawalTooSmallError extends Error {
  constructor(readonly quote: GoldWithdrawalQuote, symbol: string, decimals: number) {
    super(
      `Withdraw more than ${tokenAmountFigure(
        quote.withdrawalFee + quote.relayerTip,
        decimals,
        symbol,
      )}, which the fees take.`,
    )
    this.name = "GoldWithdrawalTooSmallError"
  }
}

/** Prices a withdrawal of `amount` gold: the executor's fee and a tip that pays the release's gas at the gold price. */
export async function quoteGoldWithdrawal(amount: bigint): Promise<GoldWithdrawalQuote> {
  const config = getConfig()
  const gold = await requireGold()
  const { decimals } = await goldToken(config)
  const [withdrawalFee, tip, price] = await Promise.all([
    withdrawalExecutorFee(gold.tuple),
    quoteGoldReleaseTip(l1PublicClient(config), {
      withdrawalSubsidy: requireTupleField(gold.tuple, "withdrawalSubsidy") as Address,
      price: gold.price,
      decimals,
    }),
    readGoldPrice(config),
  ])
  const costs = withdrawalFee + tip.relayerTip
  return {
    amount,
    withdrawalFee,
    relayerTip: tip.relayerTip,
    net: amount > costs ? amount - costs : 0n,
    usdPerToken: price.usdPerToken,
  }
}

/** The gold token's symbol and decimals, read once off its L1 token. */
export async function goldToken(
  config: WebWalletConfig = getConfig(),
): Promise<{ symbol: string; decimals: number }> {
  return tokenMetadata(config, (await requireGold()).tuple.token as Address)
}

/**
 * Withdraw `amount` gold to `recipient` on Ethereum: refuse an amount over the limits or under the fees, then one
 * sponsored burn of the gold token through the gold bridge's plain executor, which pays the quoted tip to the relayer
 * that releases it.
 */
export function submitGoldWithdrawal(
  deps: WithdrawDeps,
  recipient: Address,
  amount: bigint,
  onStage: (stage: WithdrawStage) => void,
  recipientAlias?: string,
): Promise<WithdrawalRecord> {
  return runOperation(
    {
      operationId: nextOperationId("withdraw"),
      flow: "withdraw",
      summary: `Gold to ${recipientAlias?.trim() || "Ethereum"}`,
    },
    async (op) => {
      onStage("building")
      const config = getConfig()
      const gold = await requireGold()
      const token = await goldTokenService(deps.wallet, deps.account, gold)
      const [cap, quote, { symbol, decimals }] = await Promise.all([
        txAmountCap(l1PublicClient(config), gold.tuple.portal as Address),
        quoteGoldWithdrawal(amount),
        goldToken(config),
      ])
      const limits = withdrawalLimits({
        debitAtomic: amount,
        decimals,
        valuation: goldUsdValuation(quote.usdPerToken),
        txAmountCap: cap,
      })
      if (limits.publicLimit === "over") throw new Error(withdrawalLimitRefusal("public"))
      if (limits.protocolCeiling === "over") throw new Error(withdrawalLimitRefusal("protocol"))
      if (quote.net === 0n) throw new GoldWithdrawalTooSmallError(quote, symbol, decimals)
      if ((await token.getBalance()) < amount) throw new Error("Balance not enough")
      token.setTeeSigner(await teeSignerOfToken(gold.tuple.l2Token))
      const goldDeps = { ...deps, tokenService: token }
      const ctx = await burnContext(goldDeps, recipient, gold.tuple)
      const burn = { recipient, recipientAlias, amount, relayerTip: quote.relayerTip }
      return (await runSponsoredBurn(op, goldDeps, ctx, burn, onStage)).record
    },
  )
}
