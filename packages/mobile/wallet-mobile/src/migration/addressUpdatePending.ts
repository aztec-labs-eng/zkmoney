// Persisted set of accounts whose post-migration registry address-update hasn't landed yet.
// Set when the in-flow update fails/dismisses, cleared by whichever attempt (in-flow or the
// launch-time self-heal) confirms it. Drives the "finish updating your address" affordance across
// app restarts — the self-heal's on-chain stale check is the authoritative retry trigger; this is
// only the UI marker. Mirrors migrationCompleted.ts.
import AsyncStorage from "@react-native-async-storage/async-storage"
import { logger } from "@/utils/logger"

const KEY = "@obsidion/migration/addressUpdatePending"

async function read(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY)
    const v = raw ? JSON.parse(raw) : []
    return Array.isArray(v) ? v.filter((a): a is string => typeof a === "string") : []
  } catch {
    return []
  }
}

const norm = (account: string): string => account.toLowerCase()

export async function isAddressUpdatePending(account: string): Promise<boolean> {
  return (await read()).includes(norm(account))
}

export async function setAddressUpdatePending(account: string): Promise<void> {
  const pending = await read()
  if (pending.includes(norm(account))) return
  await AsyncStorage.setItem(KEY, JSON.stringify([...pending, norm(account)]))
}

export async function clearAddressUpdatePending(account: string): Promise<void> {
  const pending = await read()
  const next = pending.filter((a) => a !== norm(account))
  if (next.length === pending.length) return
  await AsyncStorage.setItem(KEY, JSON.stringify(next))
}

export type AddressUpdatePhase = "updatingAddress" | "addressUpdatePending" | null

/**
 * Run the in-flow address-update and reconcile the marker + UI sub-state. NEVER throws — a failed
 * update keeps the marker set and surfaces the pending affordance, so migration completion is
 * never coupled to the update landing. Success clears the marker.
 */
export async function runInFlowAddressUpdate(args: {
  account: string
  update: () => Promise<void>
  onPhase: (phase: AddressUpdatePhase) => void
}): Promise<void> {
  args.onPhase("updatingAddress")
  try {
    await args.update()
    await clearAddressUpdatePending(args.account)
    args.onPhase(null)
  } catch (err) {
    logger.warn("[MigrationFlow] registry address update failed (retries via self-heal):", err)
    await setAddressUpdatePending(args.account)
    args.onPhase("addressUpdatePending")
  }
}
