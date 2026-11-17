import { formatUnits, type Address, type PublicClient } from "viem"
import {
  bridgeByToken,
  SIPA_INTENT_NAMES,
  type OxideTableRow,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import { readSipaPortalTerms, sipaIntentOf } from "@obsidion/sdk"
import { WalletError } from "../engine/errors"
import type { ChainFacts } from "./chainFacts"
import { depositRows, depositTokenRoutes } from "./depositTokenRoutes"
import type { SipaFundingToken } from "./sipaFunding"

/** A token a SIPA of the pinned table accepts. */
export interface DepositToken {
  address: Address
  symbol: string
  decimals: number
  /** The row's token: what the sweep deposits and the row's portal holds. */
  settlesIn: Address
  /** The SIPA swaps this token into `settlesIn` before it deposits (mainnet USDC and USDT). */
  swapped: boolean
}

/** What a SIPA of the pinned table accepts for one intent. */
export interface DepositTokens<T extends DepositToken = DepositToken> {
  /** Every row's tokens, product rows included: what a sweep, a recovery or a record's lookup reads. Picker order. */
  options: T[]
  /** Main's tokens: what the deposit, funding, request and limits surfaces offer. Picker order. */
  offered: T[]
  /** The default pick: the pinned bridge's token for a deposit, the fee token for a registration. */
  settlement: T
}

/** What the profile says about the accepted tokens: their names and order, and Main's portals. */
export interface DepositFactsConfig {
  assets: readonly { portal: string; symbol: string }[]
  portals?: { main: readonly string[] } | undefined
}

/** What the deposit facts read: the profile, the page's chain facts and its L1 client. */
export interface DepositFacts {
  config: DepositFactsConfig
  chain: Pick<ChainFacts, "oxideDeployment" | "deploymentTable" | "tokenMetadata">
  /** The L1 client a quote reads its row's terms through. */
  client: () => PublicClient
  /** The chain whose SIPA swap rule applies. */
  swapChainId: bigint
}

type TokenFacts = Pick<DepositFacts, "config" | "chain" | "swapChainId">

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The option a picked token settles in: itself, or the row token it swaps into. */
export function settlementOf<T extends DepositToken>(
  tokens: DepositTokens<T>,
  token: Pick<DepositToken, "settlesIn">,
): T {
  return tokens.options.find((t) => sameAddress(t.address, token.settlesIn)) ?? tokens.settlement
}

/** A token's ERC-20 symbol and decimals, off the page's read. */
export const tokenMetadata = (
  { chain }: { chain: Pick<ChainFacts, "tokenMetadata"> },
  token: Address,
) => chain.tokenMetadata(token).read()

/**
 * Every token a SIPA of the pinned table accepts for `intent`, read off the table's rows, and the ones Main offers. The
 * profile's `assets` name and order the rows they match by portal: a row the profile omits is still listed, after the
 * named ones, and an asset with no row adds nothing. Main offers the rows of the profile's `portals.main`, or of its
 * `assets` that no feature binds as a product without one, so a bridge that the manifest adds is offered nowhere
 * until the profile names its portal.
 */
export async function loadDepositTokens(
  { config, chain, swapChainId }: TokenFacts,
  intent: SipaIntentName = "deposit",
): Promise<DepositTokens> {
  const [{ pinned }, table] = await Promise.all([
    chain.oxideDeployment.read(),
    chain.deploymentTable.read(),
  ])
  const routes = depositTokenRoutes(table, swapChainId, intent)
  if (routes.length === 0) {
    throw new WalletError(
      "config.invalid",
      `The forwarding table routes no ${intent} sweep of any token`,
    )
  }
  const rank = (row: OxideTableRow) => {
    const listed = config.assets.findIndex((asset) => sameAddress(asset.portal, row.bridge.portal))
    return listed === -1 ? config.assets.length + table.rows.indexOf(row) : listed
  }
  const ordered = [...routes].sort((a, b) => rank(a.row) - rank(b.row))
  const options = await Promise.all(
    ordered.map(async (route): Promise<DepositToken> => {
      const read = await tokenMetadata({ chain }, route.token)
      const named = route.swapped
        ? undefined
        : config.assets.find((asset) => sameAddress(asset.portal, route.row.bridge.portal))
      return {
        address: route.token,
        symbol: named?.symbol ?? read.symbol,
        decimals: read.decimals,
        settlesIn: route.row.bridge.underlying as Address,
        swapped: route.swapped,
      }
    }),
  )
  const main = new Set(depositRows(table, config.portals?.main).main)
  if (!config.portals && config.assets.length) {
    const named = new Set(
      depositRows(
        table,
        config.assets.map((asset) => asset.portal),
      ).main,
    )
    for (const row of main) if (!named.has(row)) main.delete(row)
  }
  const offered = options.filter((_, i) => main.has(ordered[i]!.row))
  const settles = intent === "deposit" ? pinned.underlying : table.deployment.feeToken
  const settlement =
    options.find((t) => !t.swapped && settles && sameAddress(t.address, settles)) ?? options[0]!
  return { options, offered, settlement }
}

/** The tokens of `tokens`, `head` first. */
export function fundingTokensFrom(
  tokens: Pick<DepositTokens, "options">,
  head: SipaFundingToken,
): [SipaFundingToken, ...SipaFundingToken[]] {
  return [
    head,
    ...tokens.options.flatMap(({ address, symbol, decimals }) =>
      sameAddress(address, head.address) ? [] : [{ address, symbol, decimals }],
    ),
  ]
}

/**
 * Every token a SIPA for `intent` may be funded with, `head` first. `head` names its symbol and decimals when the
 * caller knows them; otherwise the table's listing does.
 */
export async function sipaFundingTokens(
  facts: TokenFacts,
  head: Address | SipaFundingToken,
  intent: SipaIntentName = "deposit",
): Promise<[SipaFundingToken, ...SipaFundingToken[]]> {
  const tokens = await loadDepositTokens(facts, intent)
  if (typeof head !== "string") return fundingTokensFrom(tokens, head)
  const listed = tokens.options.find((t) => sameAddress(t.address, head))
  const decimals = listed?.decimals ?? (await tokenMetadata(facts, head)).decimals
  return fundingTokensFrom(tokens, { address: head, symbol: listed?.symbol ?? "", decimals })
}

/**
 * Every token a SIPA of the pinned table accepts for any intent, `head` first: what a recovery probes an address for.
 * Without the table it is `head` alone, so a recovery still moves the token it names.
 */
export async function recoveryProbeTokens(
  facts: TokenFacts,
  head: Address,
): Promise<[SipaFundingToken, ...SipaFundingToken[]]> {
  const reads = await Promise.allSettled(
    SIPA_INTENT_NAMES.map((intent) => loadDepositTokens(facts, intent)),
  )
  const options: DepositToken[] = []
  for (const read of reads) {
    if (read.status === "rejected")
      console.warn("[recovery] accepted tokens unavailable:", read.reason)
    else
      for (const option of read.value.options)
        if (!options.some((t) => sameAddress(t.address, option.address))) options.push(option)
  }
  const listed = options.find((t) => sameAddress(t.address, head))
  const decimals = listed?.decimals ?? (await tokenMetadata(facts, head)).decimals
  return fundingTokensFrom({ options }, { address: head, symbol: listed?.symbol ?? "", decimals })
}

/** What the deposit screen quotes for one picked token: its row's fee and cap, and the row's token. */
export interface DepositDisplayFacts {
  /** The quoted fee, display units of the row's token. */
  fee: string
  /** The row's token. */
  token: Address
  /** The row's sweep fee, base units. */
  sweepFeeAtomic: bigint
  /** The row's portal `TX_AMOUNT_CAP()`, base units. */
  txAmountCap: bigint
}

/**
 * Quote a deposit of `token`: the sweep fee and the cap of the row it settles on, read fresh off that row alone. The
 * fee is stamped on the record a deposit creates, so the detail sheet can reproduce it.
 */
export async function loadDepositDisplayFacts(
  { chain, client }: Pick<DepositFacts, "chain" | "client">,
  token?: Pick<DepositToken, "settlesIn">,
  intent: SipaIntentName = "deposit",
): Promise<DepositDisplayFacts> {
  const { deployment, pinned } = await chain.oxideDeployment.read()
  const settlesIn = (token?.settlesIn ?? pinned.underlying) as Address
  const bridge = bridgeByToken(deployment, settlesIn)
  if (!bridge || !deployment.forwardingTable) {
    throw new WalletError("config.invalid", `The deployment has no ${intent} row for ${settlesIn}`)
  }
  const [terms, { decimals }] = await Promise.all([
    readSipaPortalTerms(client(), {
      forwardingTable: deployment.forwardingTable as Address,
      token: settlesIn,
      intent: sipaIntentOf(intent),
    }),
    tokenMetadata({ chain }, settlesIn),
  ])
  if (!sameAddress(terms.portal, bridge.portal)) {
    throw new WalletError(
      "config.invalid",
      `The forwarding table routes ${settlesIn} to ${terms.portal}, not its bridge`,
    )
  }
  return {
    fee: formatUnits(terms.depositFee, decimals),
    token: settlesIn,
    sweepFeeAtomic: terms.depositFee,
    txAmountCap: terms.txAmountCap,
  }
}
