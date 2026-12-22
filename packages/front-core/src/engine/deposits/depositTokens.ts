import { WalletError } from "@obsidion/core/errors"
import { formatUnits, getAddress, type Address } from "viem"
import { depositPayoutTokenFor } from "@obsidion/l1-contracts/deposit_tokens.js"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  bridgeByToken,
  SIPA_INTENT_NAMES,
  sipaIntentToken,
  type PinnedOxideDeployment,
  type OxideTableRow,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import { readSipaPortalTerms, sipaIntentOf, sipaRowKey } from "@obsidion/sdk"
import type { ChainFacts } from "../../oxide/chainFacts"
import { depositRows, depositTokenRoutes } from "../../oxide/depositTokenRoutes"
import type { SipaFundingToken } from "../../oxide/sipaFunding"
import { l1PublicClient, type PageChainConfig } from "../page/pageChain"

export interface DepositTokensConfig
  extends Pick<PageChainConfig, "l1ChainId" | "l1Chain" | "l1RpcUrl"> {
  swapChainId?: number
  assets: readonly { portal: string; symbol: string }[]
  portals: { main: readonly string[] } | undefined
}

export interface DepositTokenFacts {
  config: DepositTokensConfig
  chain: Pick<ChainFacts, "oxideDeployment" | "deploymentTable" | "tokenMetadata">
}

export interface DepositTokenOption {
  address: Address
  symbol: string
  decimals: number
  settlesIn: Address
  swapped: boolean
}

export interface DepositTokens {
  options: DepositTokenOption[]
  offered: DepositTokenOption[]
  settlement: DepositTokenOption
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function settlementOf(tokens: DepositTokens, token: DepositTokenOption): DepositTokenOption {
  return tokens.options.find((t) => sameAddress(t.address, token.settlesIn)) ?? tokens.settlement
}

export const tokenMetadata = ({ chain }: Pick<DepositTokenFacts, "chain">, token: Address) =>
  chain.tokenMetadata(token).read()

const swapChainId = (config: Pick<DepositTokensConfig, "l1ChainId" | "swapChainId">): bigint =>
  BigInt(config.swapChainId ?? config.l1ChainId)

export async function loadDepositTokens(
  { config, chain }: DepositTokenFacts,
  intent: SipaIntentName = "deposit",
): Promise<DepositTokens> {
  const [{ pinned }, table] = await Promise.all([
    chain.oxideDeployment.read(),
    chain.deploymentTable.read(),
  ])
  const routes = depositTokenRoutes(table, swapChainId(config), intent)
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
    ordered.map(async (route): Promise<DepositTokenOption> => {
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

export async function sipaFundingTokens(
  page: DepositTokenFacts,
  head: Address | SipaFundingToken,
  intent: SipaIntentName = "deposit",
): Promise<[SipaFundingToken, ...SipaFundingToken[]]> {
  const tokens = await loadDepositTokens(page, intent)
  if (typeof head !== "string") return fundingTokensFrom(tokens, head)
  const listed = tokens.options.find((t) => sameAddress(t.address, head))
  const decimals = listed?.decimals ?? (await tokenMetadata(page, head)).decimals
  return fundingTokensFrom(tokens, { address: head, symbol: listed?.symbol ?? "", decimals })
}

export async function recoveryProbeTokens(
  page: DepositTokenFacts,
  head: Address,
): Promise<[SipaFundingToken, ...SipaFundingToken[]]> {
  const reads = await Promise.allSettled(
    SIPA_INTENT_NAMES.map((intent) => loadDepositTokens(page, intent)),
  )
  const options: DepositTokenOption[] = []
  for (const read of reads) {
    if (read.status === "rejected")
      console.warn("[recovery] accepted tokens unavailable:", read.reason)
    else
      for (const option of read.value.options)
        if (!options.some((t) => sameAddress(t.address, option.address))) options.push(option)
  }
  const listed = options.find((t) => sameAddress(t.address, head))
  const decimals = listed?.decimals ?? (await tokenMetadata(page, head)).decimals
  return fundingTokensFrom({ options }, { address: head, symbol: listed?.symbol ?? "", decimals })
}

export interface DepositDisplayFacts {
  fee: string
  token: Address
  sweepFeeAtomic: bigint
  txAmountCap: bigint
}

export async function loadDepositDisplayFacts(
  { config, chain }: DepositTokenFacts,
  token?: Pick<DepositTokenOption, "settlesIn">,
  intent: SipaIntentName = "deposit",
): Promise<DepositDisplayFacts> {
  const { deployment, pinned } = await chain.oxideDeployment.read()
  const settlesIn = (token?.settlesIn ?? pinned.underlying) as Address
  const bridge = bridgeByToken(deployment, settlesIn)
  if (!bridge || !deployment.forwardingTable) {
    throw new WalletError("config.invalid", `The deployment has no ${intent} row for ${settlesIn}`)
  }
  const [terms, { decimals }] = await Promise.all([
    readSipaPortalTerms(l1PublicClient(config), {
      forwardingTable: deployment.forwardingTable as Address,
      token: settlesIn,
      rowKey: sipaRowKey(pinned.tuple, sipaIntentOf(intent)),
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

export function settlementSymbol(
  tokens: DepositTokens | undefined,
  token: string | undefined,
  fallback: string,
): string {
  const funded = token && tokens?.options.find((t) => sameAddress(t.address, token))
  return funded && tokens ? settlementOf(tokens, funded).symbol : fallback
}

export function recordedRowToken(
  config: Pick<DepositTokensConfig, "l1ChainId" | "swapChainId">,
  { deployment, pinned }: PinnedOxideDeployment,
  intent: SipaIntentName,
  token: string | undefined,
): Address {
  const funded = token
    ? getAddress(
        depositPayoutTokenFor(swapChainId(config), EthAddress.fromString(token)).toString(),
      )
    : pinned.underlying
  return sipaIntentToken(deployment, intent, funded) as Address
}

export function settlementToken(
  tokens: DepositTokens | undefined,
  token: string | undefined,
): Address | undefined {
  if (!token) return tokens?.settlement.settlesIn
  return tokens?.options.find((t) => sameAddress(t.address, token))?.settlesIn
}

export function settlementDecimals(
  tokens: DepositTokens | undefined,
  token: string | undefined,
): number | undefined {
  if (!tokens) return undefined
  const funded = token
    ? tokens.options.find((t) => sameAddress(t.address, token))
    : tokens.settlement
  return funded && settlementOf(tokens, funded).decimals
}
