import type { AztecNode } from "@aztec/aztec.js/node"

type InvoiceNode = Pick<AztecNode, "getNodeInfo" | "getBlockData">

/** A matching label is insufficient: both RPCs must identify the same deployed rollup. */
export async function invoiceNetworkTimestamp(selected: InvoiceNode, wallet: InvoiceNode): Promise<number> {
  const [requested, active] = await Promise.all([selected.getNodeInfo(), wallet.getNodeInfo()])
  if (
    requested.l1ChainId !== active.l1ChainId ||
    requested.rollupVersion !== active.rollupVersion ||
    requested.l1ContractAddresses.rollupAddress.toString() !== active.l1ContractAddresses.rollupAddress.toString()
  ) {
    throw new Error("The invoice RPC and this wallet point to different rollups. Select the same network in both.")
  }
  const header = (await selected.getBlockData("latest"))?.header
  const now = Number(header?.globalVariables.timestamp)
  if (!Number.isSafeInteger(now) || now <= 0) throw new Error("The invoice RPC returned no latest block timestamp")
  return now
}
