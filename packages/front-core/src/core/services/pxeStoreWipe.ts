/**
 * One PXE store per rollup serves every account on the device, while deposit records are kept per
 * account. Wiping the store erases every account's deposit capsules, so the wipe is recorded once,
 * device-wide, and each account reconciles against that record before its next deposit scan by
 * forgetting its claim tracking; the sync then stores its deposits again.
 */

import type { IStorageAdapter } from "../storages/adapter"
import { SIPADepositStore } from "./deposits/SIPADepositStore"

/** Device-wide, never account-scoped: the token of the latest wipe, per network id. */
export const PXE_STORE_WIPE_KEY = "@obsidion/pxe-store-wipe/v1"
/** Account-scoped: the wipe token this account last reconciled against, per network id. */
const PXE_STORE_WIPE_SEEN_KEY = "@obsidion/pxe-store-wipe/seen/v1"

type WipeTokens = Record<string, string>

async function readTokens(storage: IStorageAdapter, key: string): Promise<WipeTokens> {
  const raw = await storage.getItem(key)
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as WipeTokens)
      : {}
  } catch {
    return {}
  }
}

/** Records that the PXE store of `networkId` is being wiped. Returns the wipe's token. */
export async function markPxeStoreWiped(
  storage: IStorageAdapter,
  networkId: string,
): Promise<string> {
  const tokens = await readTokens(storage, PXE_STORE_WIPE_KEY)
  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  tokens[networkId] = token
  await storage.setItem(PXE_STORE_WIPE_KEY, JSON.stringify(tokens))
  return token
}

export interface ReconcilePxeStoreWipeArgs {
  storage: IStorageAdapter
  networkId: string
  recipientL2Address: string
  /** Defaults to the singleton. Test seam. */
  sipaDeposits?: Pick<SIPADepositStore, "resetClaimTracking">
}

/**
 * Runs before an account's deposit scan. When the store was wiped since this account last looked,
 * resets the account's claim tracking and remembers the wipe. Returns whether a reset ran.
 */
export async function reconcilePxeStoreWipe(args: ReconcilePxeStoreWipeArgs): Promise<boolean> {
  const wiped = (await readTokens(args.storage, PXE_STORE_WIPE_KEY))[args.networkId]
  if (!wiped) return false
  const seen = await readTokens(args.storage, PXE_STORE_WIPE_SEEN_KEY)
  if (seen[args.networkId] === wiped) return false
  const store = args.sipaDeposits ?? SIPADepositStore.get(args.storage)
  await store.resetClaimTracking({
    recipientL2Address: args.recipientL2Address,
    networkId: args.networkId,
  })
  seen[args.networkId] = wiped
  await args.storage.setItem(PXE_STORE_WIPE_SEEN_KEY, JSON.stringify(seen))
  return true
}
