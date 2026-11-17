import type { PageFacts } from "../../session/pageChain"
import { getAddress, type Address } from "viem"
import { depositPayoutTokenFor, MAINNET_CHAIN_ID } from "@oxide/l1-contracts"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  sipaIntentToken,
  type PinnedOxideDeployment,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import {
  fundingTokensFrom,
  loadDepositDisplayFacts as quoteDeposit,
  loadDepositTokens as loadAcceptedTokens,
  recoveryProbeTokens as probeTokens,
  settlementOf,
  sipaFundingTokens as fundingTokens,
  tokenMetadata,
  useStore,
  type DepositFacts,
  type DepositToken,
  type DepositTokens as AcceptedTokens,
  type SipaFundingToken,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import { useSession } from "../../session/session"
import { isDemoMode } from "../../dev/demoFlag"
import { l1PublicClient } from "../../config/oxideTuple"
import { ICONS } from "../../ui/CoinIcon/coinIcons"
import testIcon from "../../assets/deposit/ethereum.webp"

export { fundingTokensFrom, settlementOf, tokenMetadata }
export type { DepositDisplayFacts } from "@obsidion/front-core"

/** An accepted token, with the coin icon the web shows for it. */
export type DepositTokenOption = DepositToken & { icon: string }

/** What a SIPA of the pinned table accepts for one intent, each token with its icon. */
export type DepositTokens = AcceptedTokens<DepositTokenOption>

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The chain whose SIPA swap rule applies. A dev demo shows the mainnet shape on any chain. */
function swapChainId(config: WebWalletConfig): bigint {
  return import.meta.env.DEV && isDemoMode() ? MAINNET_CHAIN_ID : BigInt(config.l1ChainId)
}

/** The page's deposit facts: its profile and chain, its L1 client and the swap rule's chain. */
const depositFacts = (page: PageFacts): DepositFacts => ({
  ...page,
  client: () => l1PublicClient(page.config),
  swapChainId: swapChainId(page.config),
})

/** The accepted tokens for `intent`, each with its icon. */
export async function loadDepositTokens(
  page: PageFacts,
  intent: SipaIntentName = "deposit",
): Promise<DepositTokens> {
  const tokens = await loadAcceptedTokens(depositFacts(page), intent)
  const icons = new Map(
    tokens.options.map((t) => [t, { ...t, icon: ICONS[t.symbol] ?? testIcon }] as const),
  )
  const withIcon = (t: DepositToken) => icons.get(t)!
  return {
    options: tokens.options.map(withIcon),
    offered: tokens.offered.map(withIcon),
    settlement: withIcon(tokens.settlement),
  }
}

/** A component's read of the accepted tokens. */
export interface DepositTokensRead {
  /** Undefined until read. */
  tokens?: DepositTokens
  /** The last read failed and none has landed since. A failed read is retried while shown. */
  failed: boolean
  /** Reads again now. */
  retry: () => void
}

/** {@link loadDepositTokens} for a component, with its loading and failure states. */
export function useDepositTokensRead(intent: SipaIntentName = "deposit"): DepositTokensRead {
  const read = useSession().page.depositTokens(intent)
  const state = useStore(read)
  return {
    tokens: state.status === "ready" ? state.value : undefined,
    failed: state.status === "failed",
    retry: read.refresh,
  }
}

/** {@link loadDepositTokens} for a component; undefined until read. A failed read is retried while shown. */
export function useDepositTokens(intent: SipaIntentName = "deposit"): DepositTokens | undefined {
  return useDepositTokensRead(intent).tokens
}

/**
 * What a deposit of `token` credits. A row's own token credits its L2 asset one to one, less the row fee; a token the
 * SIPA swaps credits `settlement`, its row's token, at the market rate.
 */
export function depositCreditNote(
  token: DepositTokenOption,
  settlement: DepositTokenOption,
): string {
  return token.swapped
    ? `${token.symbol} is swapped to ${settlement.symbol} at the market rate, so the ${settlement.symbol} credited can differ.`
    : `Each ${token.symbol} you send is credited as 1 ${token.symbol}, less the fee.`
}

/** {@link fundingTokens} for the page. */
export const sipaFundingTokens = (
  page: PageFacts,
  head: Address | SipaFundingToken,
  intent: SipaIntentName = "deposit",
) => fundingTokens(depositFacts(page), head, intent)

/** {@link probeTokens} for the page. */
export const recoveryProbeTokens = (page: PageFacts, head: Address) =>
  probeTokens(depositFacts(page), head)

/** {@link quoteDeposit} for the page. */
export const loadDepositDisplayFacts = (
  page: PageFacts,
  token?: Pick<DepositToken, "settlesIn">,
  intent: SipaIntentName = "deposit",
) => quoteDeposit(depositFacts(page), token, intent)

/** The symbol a funding in `token` settles in; `fallback` until the tokens are read, or for a token the table omits. */
export function settlementSymbol(
  tokens: DepositTokens | undefined,
  token: string | undefined,
  fallback: string,
): string {
  const funded = token && tokens?.options.find((t) => sameAddress(t.address, token))
  return funded && tokens ? settlementOf(tokens, funded).symbol : fallback
}

/**
 * The row token a recorded SIPA's funds in `token` settle on, by the swap rule and the intent's row
 * rule: the pinned bridge's underlying for a record that predates token tracking. Reads nothing.
 */
export function recordedRowToken(
  config: WebWalletConfig,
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

/**
 * The row token a funding in `token` settles on: the pinned bridge's for a record that predates token tracking.
 * Undefined until read, or for a token the table omits.
 */
export function settlementToken(
  tokens: DepositTokens | undefined,
  token: string | undefined,
): Address | undefined {
  if (!token) return tokens?.settlement.settlesIn
  return tokens?.options.find((t) => sameAddress(t.address, token))?.settlesIn
}

/** The decimals of the row a funding in `token` settles on: the units of its record's amounts. */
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
