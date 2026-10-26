/**
 * Settings recovery for a deposit address the previous Aztec generation handed out. That
 * generation's bundle is loaded only when this browser's own retired databases lack the address.
 */
import { SIPADepositStore } from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { getOtherManifestSources, getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { importHistoricActivityOnce } from "../migration/historicActivityImport"
import { sourceChain } from "../migration/historicTokenContext"
import { replaySourceHistory } from "../migration/sourceHistoryReplay"

/** Imports the previous generation's records until one is `sipa`. */
export async function findPreviousVersionDeposit(
  sipa: Address,
  active: { wallet: ObsidionWallet; account: ObsidionAccount },
): Promise<void> {
  const store = SIPADepositStore.get(webStorage)
  const found = async () => {
    await store.load()
    return store.get(sipa) !== null
  }
  await importHistoricActivityOnce()
  if (await found()) return

  const config = getConfig()
  const masterSecret = await getAuthService().getSecretKey()
  if (!masterSecret) throw new Error("Unlock your wallet with your passkey and try again.")
  const publicClient = l1PublicClient(config)
  const [current, sources, scanHead] = await Promise.all([
    getOxideTuple(config),
    getOtherManifestSources(config),
    publicClient.getBlockNumber({ cacheTime: 0 }),
  ])
  for (const tuple of sources) {
    // A deployment without SIPAs, such as Sky savings, handed out no deposit address.
    if (!tuple.depositSIPAImplementation && !tuple.registrationSIPAImplementation) continue
    const chain = await sourceChain(active, current, tuple)
    if (chain.kind !== "generation") continue
    await replaySourceHistory({
      session: chain.session,
      tuple,
      publicClient,
      masterSecret,
      scanHead,
      deployments: sources.filter((t) => t.rollupVersion === tuple.rollupVersion),
    })
    if (await found()) return
  }
}
