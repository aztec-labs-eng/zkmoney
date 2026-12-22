import type { Address, PublicClient } from "viem"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { readForwardingTableRow } from "@obsidion/l1-contracts/forwarding_table.js"
import type { SipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"

export interface SipaRoute {
  forwardingTable: Address
  token: Address
  rowKey: Address | SipaIntent
}

export interface SipaPortalTerms {
  portal: Address
  token: Address
  depositFee: bigint
  txAmountCap: bigint
}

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
