import type { InvestLineFigures, SpotAsset } from "@obsidion/front-core/headless"
import { EXECUTOR_UNWRAP_BRIDGE, ethUsdFeedOf } from "@obsidion/sdk"
import type { Address } from "viem"
import type { WithdrawalReceiveAsset } from "../../withdraw/withdrawAssets"

/**
 * How an investing asset leaves the wallet: the coin it lands as on Ethereum, whether its release
 * unwraps it to that native coin, and the feed the prover's oracle values a tip in it by.
 */
export interface InvestExit {
  coin: WithdrawalReceiveAsset
  unwraps: boolean
  tipFeed: (chainId: bigint) => Address
}

/** Each bridge an investing asset can leave through, by its tuple's bridge key. */
const EXITS: Readonly<Record<string, InvestExit>> = {
  // The executor's unwrap adapter takes wrapped ether alone and pays ETH.
  [EXECUTOR_UNWRAP_BRIDGE]: {
    coin: "ETH",
    unwraps: true,
    tipFeed: (chainId) => ethUsdFeedOf({ chainId }),
  },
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
