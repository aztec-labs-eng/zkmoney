/** A DAI pot's card numbers, read by a PXE of the card's own that lives in memory and never proves. */
import { createLogger } from "@aztec/foundation/log"
import { AztecSQLiteOPFSStore } from "@aztec/kv-store/sqlite-opfs"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import type { AztecNode } from "@aztec/aztec.js/node"
import { createNode, openPotLedger, type PaylinkParams } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { getOxideTuple } from "../../config/oxideTuple"
import type { PotCardNumbers } from "./potCard"

/** `node`: the wallet's own client inside the app, so the read uses the node and key the wallet does. */
export async function openPotLedgerReader(
  params: PaylinkParams,
  node?: AztecNode,
): Promise<() => Promise<PotCardNumbers>> {
  const config = getConfig()
  node ??= createNode(config.nodeUrl, config.nodeApiKey)
  const [tuple, splitArtifact, tokenArtifact, store] = await Promise.all([
    getOxideTuple(config),
    getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkSplit),
    getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken),
    AztecSQLiteOPFSStore.open(createLogger("pot-card:pxe:data"), undefined, true),
  ])
  const read = await openPotLedger({
    node,
    store,
    params,
    splitArtifact,
    tokenArtifact,
    token: AztecAddress.fromStringUnsafe(tuple.l2Token),
  })
  return async () => {
    const { raised, contributions } = await read()
    return { raised, contributions }
  }
}
