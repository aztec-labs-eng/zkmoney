import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { depositPayoutTokenFor, depositTokensFor } from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  feeTokenRow,
  sipaIntentRow,
  type OxideBridge,
  type OxideDeployment,
  type OxideDeploymentTable,
  type OxideFeature,
  type OxideTableRow,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { Address } from "viem"
import { SKY_PROJECT, SKY_ROLES, VAULT_PROJECT, VAULT_ROLES } from "@obsidion/core/oxide"

export interface DepositTokenRoute {
  token: Address
  row: OxideTableRow
  swapped: boolean
}

export function depositTokenRoutes(
  table: OxideDeploymentTable,
  chainId: number | bigint,
  intent: SipaIntentName = "deposit",
): DepositTokenRoute[] {
  const chain = BigInt(chainId)
  const routes: DepositTokenRoute[] = []
  const seen = new Set<string>()
  const add = (token: EthAddress, row: OxideTableRow, swapped: boolean) => {
    const key = token.toString().toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    routes.push({ token: token.toString() as Address, row, swapped })
  }
  for (const row of table.rows) {
    if (sipaIntentRow(table, intent, row.bridge.underlying)?.bridge !== row.bridge) continue
    const own = EthAddress.fromString(row.bridge.underlying)
    if (depositPayoutTokenFor(chain, own).equals(own)) add(own, row, false)
    for (const token of depositTokensFor(chain, own)) {
      if (!token.equals(own) && depositPayoutTokenFor(chain, token).equals(own))
        add(token, row, true)
    }
  }
  return routes
}

export interface ProductRow {
  row: OxideTableRow
  feature: OxideFeature
  role: string
}

export interface DepositRows {
  main: OxideTableRow[]
  product: ProductRow[]
}

const MAIN_ROLES: Readonly<Record<string, string>> = {
  [SKY_PROJECT]: SKY_ROLES.base,
  [VAULT_PROJECT]: VAULT_ROLES.base,
}

function productBinding(
  deployment: OxideDeployment,
  bridge: OxideBridge,
): Omit<ProductRow, "row"> | undefined {
  if (bridge.id === undefined) return undefined
  for (const feature of deployment.features ?? []) {
    const role = Object.keys(feature.bridges).find(
      (role) => feature.bridges[role] === bridge.id && role !== MAIN_ROLES[feature.project],
    )
    if (role !== undefined) return { feature, role }
  }
  return undefined
}

export function depositRows(
  table: OxideDeploymentTable,
  mainPortals?: readonly string[],
): DepositRows {
  const fee = feeTokenRow(table)
  if (mainPortals) {
    const listed = new Set(mainPortals.map((portal) => portal.toLowerCase()))
    const main = table.rows.filter(
      (row) => row === fee || listed.has(row.bridge.portal.toLowerCase()),
    )
    return { main, product: [] }
  }
  const rows: DepositRows = { main: [], product: [] }
  for (const row of table.rows) {
    const binding = row === fee ? undefined : productBinding(table.deployment, row.bridge)
    if (binding) rows.product.push({ row, ...binding })
    else rows.main.push(row)
  }
  return rows
}

export function mainDepositTokenRoutes(
  table: OxideDeploymentTable,
  chainId: number | bigint,
  intent: SipaIntentName = "deposit",
): DepositTokenRoute[] {
  const main = new Set(depositRows(table).main)
  return depositTokenRoutes(table, chainId, intent).filter((route) => main.has(route.row))
}

export function sweepsInto(chainId: number | bigint, sent: string, rowToken: string): boolean {
  try {
    return depositPayoutTokenFor(BigInt(chainId), EthAddress.fromString(sent)).equals(
      EthAddress.fromString(rowToken),
    )
  } catch {
    return false
  }
}
