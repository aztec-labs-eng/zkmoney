/**
 * The pinned deployment's forwarding-table rows, read off L1. The table owner can change a row at any time, so a
 * caller re-reads the table rather than keeping it for the life of a deposit.
 */
import type { Address, PublicClient } from "viem"
import { OxidePortalAbi, readForwardingTableRow, SipaIntent } from "@oxide/l1-contracts"
import {
  SIPA_INTENT_NAMES,
  type OxideBridge,
  type OxideDeployment,
  type OxideDeploymentTable,
  type OxideRowTerms,
  type OxideTableRow,
  type SipaIntentName,
} from "@obsidion/core/oxide"

const SIPA_INTENTS: Record<SipaIntentName, SipaIntent> = {
  deposit: SipaIntent.Deposit,
  registration: SipaIntent.Registration,
  metadata: SipaIntent.UpdateMetadata,
}

/** The factory intent of a row intent. */
export function sipaIntentOf(intent: SipaIntentName): SipaIntent {
  return SIPA_INTENTS[intent]
}

/**
 * Every bridge's row: each intent's terms and the portal's cap. A bridge the table lists for no intent has no row, and
 * neither has one whose token the table routes to another portal: the manifest and the table disagree, and offering it
 * would sweep into a portal the bridge does not name. A failed read still throws.
 */
export async function readDeploymentTable(
  client: PublicClient,
  deployment: OxideDeployment,
): Promise<OxideDeploymentTable> {
  if (!deployment.forwardingTable) {
    throw new Error(`Deployment ${deployment.label} publishes no forwarding table`)
  }
  const forwardingTable = deployment.forwardingTable as Address
  const read = await Promise.all(
    deployment.bridges.map((bridge) => readBridgeRow(client, forwardingTable, bridge)),
  )
  const rows = read.flatMap((entry) => (entry ? [entry.row] : []))
  const beneficiary = read.find((entry) => entry?.beneficiary)?.beneficiary
  return { deployment, rows, ...(beneficiary ? { beneficiary } : {}) }
}

async function readBridgeRow(
  client: PublicClient,
  forwardingTable: Address,
  bridge: OxideBridge,
): Promise<{ row: OxideTableRow; beneficiary: Address } | undefined> {
  const reads = await Promise.all(
    SIPA_INTENT_NAMES.map((intent) =>
      readForwardingTableRow(
        client as never,
        forwardingTable,
        bridge.underlying as Address,
        SIPA_INTENTS[intent],
      ),
    ),
  )
  const intents: Partial<Record<SipaIntentName, OxideRowTerms>> = {}
  let beneficiary: Address | undefined
  for (const [i, intent] of SIPA_INTENT_NAMES.entries()) {
    const row = reads[i]
    if (!row) continue
    if (row.portal.toLowerCase() !== bridge.portal.toLowerCase()) {
      console.warn(
        `Forwarding table ${forwardingTable} routes ${bridge.underlying} to ${row.portal}, not to bridge ` +
          `${bridge.key ?? bridge.portal}; the bridge is left out`,
      )
      return undefined
    }
    intents[intent] = { sweepTip: row.sweepTip, beneficiaryFee: row.beneficiaryFee }
    beneficiary = row.beneficiary
  }
  if (!beneficiary) return undefined
  const txAmountCap = await client.readContract({
    address: bridge.portal as Address,
    abi: OxidePortalAbi,
    functionName: "TX_AMOUNT_CAP",
  })
  return { row: { bridge, intents, txAmountCap }, beneficiary }
}
