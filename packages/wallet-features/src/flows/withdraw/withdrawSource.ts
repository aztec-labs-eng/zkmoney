import type { InvestLineFigures, SpotAsset } from "@obsidion/front-core/headless"
import { EXECUTOR_UNWRAP_BRIDGE, type AcrossOutToken } from "@obsidion/sdk"
import { acrossOutTokens, type BridgeOutConfig } from "./bridgeOutQuote"
import type { WithdrawalReceiveAsset } from "../../withdraw/withdrawAssets"

/** How an investing asset leaves the wallet: the coin it lands as on Ethereum. */
export interface InvestExit {
  coin: WithdrawalReceiveAsset
}

/** Each bridge an investing asset can leave through, by its tuple's bridge key. */
const EXITS: Readonly<Record<string, InvestExit>> = {
  // The executor's unwrap adapter takes wrapped ether alone and pays ETH.
  [EXECUTOR_UNWRAP_BRIDGE]: { coin: "ETH" },
}

/** How `asset` leaves, by the bridge its tuple names; undefined where no withdrawal takes it. */
export const investExit = (asset: Pick<SpotAsset, "held">): InvestExit | undefined => {
  const key = asset.held.tuple.bridgeKey
  return key === undefined ? undefined : EXITS[key]
}

/**
 * What a withdrawal draws on: Wallet's dollar balance, or an investing asset that has an exit, which
 * leaves through the investing asset's own withdrawal.
 */
export type WithdrawSource =
  | { kind: "wallet" }
  | { kind: "invest"; line: InvestLineFigures; exit: InvestExit }

const WALLET: WithdrawSource = { kind: "wallet" }

/**
 * The investing assets the withdraw flow offers as From: each that has an exit and is held. A
 * donation and an ether.fi Cash address take only what their route pays, so they offer none.
 */
export function selectInvestSources(
  lines: readonly InvestLineFigures[],
  payee: { donation: boolean; etherfiCash: boolean },
): (InvestLineFigures & { units: bigint; exit: InvestExit })[] {
  if (payee.donation || payee.etherfiCash) return []
  return lines.flatMap((line) => {
    const exit = investExit(line.asset)
    return exit && line.units !== undefined && line.units > 0n
      ? [{ ...line, units: line.units, exit }]
      : []
  })
}

/**
 * The From a withdrawal draws on: the picked asset's line as it reads now, or Wallet. A picked asset
 * stays picked while its balance falls to nothing, so a withdrawal on its way keeps its own steps.
 * A donation or an ether.fi Cash address draws on Wallet whatever was picked.
 */
export function selectWithdrawSource(
  lines: readonly InvestLineFigures[],
  picked: string | undefined,
  payee: { donation: boolean; etherfiCash: boolean },
): WithdrawSource {
  if (picked === undefined || payee.donation || payee.etherfiCash) return WALLET
  const line = lines.find((l) => l.asset.id === picked)
  const exit = line && investExit(line.asset)
  return line && exit ? { kind: "invest", line, exit } : WALLET
}

/**
 * Where a withdrawal from `source` lands when the source fixes it: an investing asset only as its
 * exit's coin on Ethereum, with no other network, coin, swap or bridge. Undefined for Wallet, whose
 * route is picked.
 */
export function withdrawSourceDestination(
  source: WithdrawSource,
  l1ChainId: number,
): { chainId: number; coin: WithdrawalReceiveAsset } | undefined {
  return source.kind === "invest" ? { chainId: l1ChainId, coin: source.exit.coin } : undefined
}

/** A network an investing asset's withdrawal can land on, and Across's minutes to it after release. */
export interface InvestDestination {
  chainId: number
  name: string
  /** Undefined on Ethereum, which the release pays directly. */
  etaMinutes?: number
  /** What it can land as there: ETH on Ethereum, and any token Across lands on another chain. */
  tokens: readonly AcrossOutToken[]
}

/**
 * Where an investing asset's withdrawal can land: Ethereum first, as ETH, then each Across chain
 * with the tokens of its `out` list that Across lands there.
 */
export function selectInvestDestinations(
  config: Pick<BridgeOutConfig, "features">,
  l1: { chainId: number; name: string },
): InvestDestination[] {
  const chains = config.features.across?.chains ?? []
  return [
    { ...l1, tokens: ["ETH"] },
    ...chains.flatMap(({ chainId, name, etaMinutes, out }) => {
      const tokens = acrossOutTokens(chainId, out)
      return tokens.length > 0 ? [{ chainId, name, etaMinutes, tokens }] : []
    }),
  ]
}
