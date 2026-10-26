/**
 * Settings recovery for a deposit address the previous Aztec generation handed out. That
 * generation's bundle is loaded only when this browser's own retired databases lack the address.
 * The cutover's import carries settled deposits only, so the record is copied here in any phase.
 */
import { retiredSipaDeposit, SIPADepositStore, type SIPADepositRecord } from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { getOtherManifestSources, getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { getActiveStorageId, withSessionLock } from "../../platform/storage/activeStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { sourceChain } from "../migration/historicTokenContext"
import { readSourceHistory } from "../migration/sourceHistoryReplay"

/** Copies `sipa`'s record from the previous generation into this rollup's store, when it has one. */
export async function findPreviousVersionDeposit(
  sipa: Address,
  active: { wallet: ObsidionWallet; account: ObsidionAccount },
): Promise<void> {
  const storageId = getActiveStorageId()
  const record =
    (await webStorage.readOtherDatabases((db) => retiredSipaDeposit(db, sipa))).find(Boolean) ??
    (await fromSourceGeneration(sipa, active))
  if (!record) return
  const { sipaAddress, ...rest } = record
  await withSessionLock(async () => {
    if (getActiveStorageId() !== storageId) throw new Error("the account changed during the lookup")
    await SIPADepositStore.get(webStorage).create(sipaAddress, rest, { strict: true })
  })
}

async function fromSourceGeneration(
  sipa: Address,
  active: { wallet: ObsidionWallet; account: ObsidionAccount },
): Promise<SIPADepositRecord | null> {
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
    const db = await readSourceHistory({
      session: chain.session,
      tuple,
      publicClient,
      masterSecret,
      scanHead,
      deployments: sources.filter((t) => t.rollupVersion === tuple.rollupVersion),
    })
    const record = retiredSipaDeposit(db, sipa)
    if (record) return record
  }
  return null
}
