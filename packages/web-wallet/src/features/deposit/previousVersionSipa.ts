/**
 * Settings recovery for a deposit address the previous Aztec generation handed out. That
 * generation's bundle is loaded only when this browser's own retired databases lack the address.
 * The cutover's import carries settled deposits only, so the record is copied here in any phase.
 */
import { retiredSipaDeposit, type SipaDepositFields } from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { getOtherManifestSources, getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { session } from "../../platform/session"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { sourceChain } from "../migration/historicTokenContext"
import { readSourceHistory } from "../migration/sourceHistoryReplay"
import copy from "./sipaRecovery.copy"

/** Copies `sipa`'s record from the previous generation into this rollup's store, when it has one. */
export async function findPreviousVersionDeposit(
  sipa: Address,
  active: { wallet: ObsidionWallet; account: ObsidionAccount },
): Promise<void> {
  // The lookup's account: a switch during it never writes into another account's store.
  const { sipaDeposits } = session()
  const record =
    (await webStorage.readOtherDatabases((db) => retiredSipaDeposit(db, sipa))).find(Boolean) ??
    (await fromSourceGeneration(sipa, active))
  if (record) await sipaDeposits.adopt(record)
}

async function fromSourceGeneration(
  sipa: Address,
  active: { wallet: ObsidionWallet; account: ObsidionAccount },
): Promise<SipaDepositFields | null> {
  const config = getConfig()
  const masterSecret = await getAuthService().getSecretKey()
  if (!masterSecret) throw new Error(copy.unlockPasskey)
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
    const db = await readSourceHistory({
      session: chain.session,
      tuple,
      publicClient,
      masterSecret,
      scanHead,
      handle: loadWalletIdentity()?.handle,
      deployments: sources.filter((t) => t.rollupVersion === tuple.rollupVersion),
    })
    const record = retiredSipaDeposit(db, sipa)
    if (record) return record
  }
  return null
}
