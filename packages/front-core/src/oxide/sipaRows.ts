import {
  bridgeUnderlying,
  SIPA_INTENT_NAMES,
  type OxideDeploymentTable,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import type { SipaDeposit, SIPASweep } from "../engine/deposits/sipaDeposits"
import { depositTokenRoutes } from "./depositTokenRoutes"
import { isNativeEth, type SipaFundingToken } from "./sipaFunding"
import { sipaIntentName, sipaRecordIntent } from "./sipaRoute"

export interface SipaRow {
  portal: Address
  l2Token: string
  token: SipaFundingToken
  swapped: SipaFundingToken[]
  intents: SipaIntentName[]
}

export async function sipaRows(
  table: OxideDeploymentTable,
  chainId: number | bigint,
  metadata: (token: Address) => Promise<Omit<SipaFundingToken, "address">>,
): Promise<SipaRow[]> {
  const meta = async (address: Address): Promise<SipaFundingToken> => ({
    address,
    ...(await metadata(address)),
  })
  const routes = SIPA_INTENT_NAMES.map((intent) => ({
    intent,
    routes: depositTokenRoutes(table, chainId, intent),
  }))
  const rows = table.rows.filter((row) =>
    routes.some((r) => r.routes.some((route) => route.row === row)),
  )
  return Promise.all(
    rows.map(async (row): Promise<SipaRow> => {
      const swapped = [
        ...new Set(
          routes.flatMap((r) =>
            r.routes
              .filter((route) => route.row === row && route.swapped)
              .map((route) => route.token),
          ),
        ),
      ]
      return {
        portal: row.bridge.portal as Address,
        l2Token: row.bridge.l2Token,
        token: await meta(row.bridge.underlying as Address),
        swapped: await Promise.all(swapped.map(meta)),
        intents: routes
          .filter((r) => r.routes.some((route) => route.row === row))
          .map((r) => r.intent),
      }
    }),
  )
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function sipaRowByPortal(rows: readonly SipaRow[], portal: string): SipaRow | undefined {
  return rows.find((row) => sameAddress(row.portal, portal))
}

export function sipaRowByL2Token(rows: readonly SipaRow[], l2Token: string): SipaRow | undefined {
  return rows.find((row) => sameAddress(row.l2Token, l2Token))
}

export function sipaRowByFunding(
  rows: readonly SipaRow[],
  token: string | undefined,
): SipaRow | undefined {
  if (!token) return undefined
  return rows.find(
    (row) =>
      sameAddress(row.token.address, token) ||
      row.swapped.some((t) => sameAddress(t.address, token)),
  )
}

export function sipaRowSweepTokens(row: SipaRow): SipaFundingToken[] {
  const ether = row.swapped.filter((token) => isNativeEth(token.address))
  return [...ether, row.token, ...row.swapped.filter((token) => !isNativeEth(token.address))]
}

export function sipaRowFundingTokens(rows: readonly SipaRow[]): SipaFundingToken[] {
  const seen = new Set<string>()
  return rows
    .flatMap((row) => [row.token, ...row.swapped])
    .filter((token) => {
      const key = token.address.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

export function sipaIntentRows(rows: readonly SipaRow[], intent: SipaDeposit["intent"]): SipaRow[] {
  const name = sipaIntentName(sipaRecordIntent(intent))
  return rows.filter((row) => row.intents.includes(name))
}

export function sipaDefaultRow(
  tuple: OxideEnvTuple,
  rows: readonly SipaRow[],
  intent: SipaDeposit["intent"],
): SipaRow {
  const settling = sipaIntentRows(rows, intent)
  return (
    (sipaIntentName(sipaRecordIntent(intent)) === "deposit" &&
      sipaRowByFunding(settling, bridgeUnderlying(tuple))) ||
    settling[0] ||
    rows[0]!
  )
}

export function sipaSweepRow(
  tuple: OxideEnvTuple,
  rows: readonly SipaRow[],
  sweep: { portal?: string },
  intent: SipaDeposit["intent"],
): SipaRow {
  return (
    (sweep.portal && sipaRowByPortal(rows, sweep.portal)) || sipaDefaultRow(tuple, rows, intent)
  )
}

export function sipaRowCredit(
  row: SipaRow,
): Pick<SIPASweep, "portal" | "l2Token" | "tokenAddress" | "tokenSymbol" | "tokenDecimals"> {
  return {
    portal: row.portal,
    l2Token: row.l2Token,
    tokenAddress: row.token.address,
    tokenSymbol: row.token.symbol,
    tokenDecimals: row.token.decimals,
  }
}
