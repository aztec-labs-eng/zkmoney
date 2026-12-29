/**
 * What a SIPA's sweep of one token deposits into: the portal its forwarding-table row names, the fee taken off the
 * balance, and the portal's per-transaction cap. The table owner can change a row, so a caller re-reads the terms
 * rather than keeping them for the life of a deposit.
 */
import type { Address, PublicClient } from "viem"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { readForwardingTableRow } from "@obsidion/l1-contracts/forwarding_table.js"
import type { SipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"

/** The forwarding-table row a sweep routes through. */
export interface SipaRoute {
  forwardingTable: Address
  /** The token the sweep settles in: the row's key. */
  token: Address
  /** What the table keys the SIPA's rows by: its factory, or its intent on the intent factory's table. */
  rowKey: Address | SipaIntent
}

export interface SipaPortalTerms {
  /** The row's portal. */
  portal: Address
  /** The portal's settlement token. */
  token: Address
  /** The row's sweep tip plus its beneficiary fee: taken off every sweep. */
  depositFee: bigint
  /** The portal's `TX_AMOUNT_CAP()`: the most one sweep may deposit. */
  txAmountCap: bigint
}

/** The forwarding table has no row for the route's token and key, so a sweep on it reverts. */
export class SipaRouteMissingError extends Error {
  constructor(readonly route: SipaRoute) {
    super(
      `Forwarding table ${route.forwardingTable} routes no sweep of ${route.token} for this intent`,
    )
    this.name = "SipaRouteMissingError"
  }
}

export async function readSipaPortalTerms(
  client: PublicClient,
  route: SipaRoute,
): Promise<SipaPortalTerms> {
  const { portal, depositFee } = await readSipaRouteFee(client, route)
  const txAmountCap = await client.readContract({
    address: portal,
    abi: OxidePortalAbi,
    functionName: "TX_AMOUNT_CAP",
  })
  return { portal, token: route.token, depositFee, txAmountCap }
}

/** The row's portal and the fee every sweep on it pays: the row alone, without the portal's cap. */
export async function readSipaRouteFee(
  client: PublicClient,
  route: SipaRoute,
): Promise<Pick<SipaPortalTerms, "portal" | "depositFee">> {
  const row = await readForwardingTableRow(
    client as never,
    route.forwardingTable,
    route.token,
    route.rowKey,
  )
  if (!row) throw new SipaRouteMissingError(route)
  return { portal: row.portal, depositFee: row.sweepTip + row.beneficiaryFee }
}
