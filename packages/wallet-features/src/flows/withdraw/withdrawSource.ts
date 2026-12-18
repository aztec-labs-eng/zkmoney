import type { InvestLineFigures, SpotAsset } from "@obsidion/front-core/headless"
import { EXECUTOR_UNWRAP_BRIDGE } from "@obsidion/sdk"

/**
 * What a withdrawal draws on: Wallet's dollar balance, or an investing asset held as wrapped ether,
 * which leaves as ETH through the Ether page's withdrawal.
 */
export type WithdrawSource = { kind: "wallet" } | { kind: "invest"; line: InvestLineFigures }

const WALLET: WithdrawSource = { kind: "wallet" }

/** Whether an investing asset leaves as ETH: the unwrap adapter takes wrapped ether alone. */
export const leavesAsEth = (asset: Pick<SpotAsset, "held">): boolean =>
  asset.held.tuple.bridgeKey === EXECUTOR_UNWRAP_BRIDGE

/**
 * The investing assets the withdraw flow offers as From: each that leaves as ETH and is held. A
 * donation and an ether.fi Cash address take only what their route pays, so they offer none.
 */
export function selectEthSources(
  lines: readonly InvestLineFigures[],
  payee: { donation: boolean; etherfiCash: boolean },
): (InvestLineFigures & { units: bigint })[] {
  if (payee.donation || payee.etherfiCash) return []
  return lines.filter(
    (line): line is InvestLineFigures & { units: bigint } =>
      leavesAsEth(line.asset) && line.units !== undefined && line.units > 0n,
  )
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
  return line && leavesAsEth(line.asset) ? { kind: "invest", line } : WALLET
}

/**
 * Where a withdrawal from `source` lands when the source fixes it: an investing asset only as ETH on
 * Ethereum, with no other network, coin, swap or bridge. Undefined for Wallet, whose route is picked.
 */
export function withdrawSourceDestination(
  source: WithdrawSource,
  l1ChainId: number,
): { chainId: number; coin: "ETH" } | undefined {
  return source.kind === "invest" ? { chainId: l1ChainId, coin: "ETH" } : undefined
}
