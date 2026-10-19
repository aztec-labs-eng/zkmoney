/**
 * The account's upgrade lock. From an upgrade's start until the account is fully upgraded here,
 * Home shows Main as it stood at the start and nothing from the new version, so a balance is never
 * counted on both. Released, the account is current on this version. Both are keyed to the
 * deployment the profile pins.
 */
import { useSyncExternalStore } from "react"
import { UpgradeActivity, type MetadataMigrationRecord } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { isDemoMode } from "../../dev/demoFlag"
import { createExternalState } from "../../lib/externalState"
import { walletStorage } from "../../platform/storage/walletStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

export type UpgradeLock =
  | { state: "pending" }
  | { state: "held"; main?: bigint }
  | { state: "released" }

const lockKey = (account: string) => `webwallet.upgradeLock/${account.toLowerCase()}`
const versionKey = (account: string) => `webwallet.version/${account.toLowerCase()}`
const pinned = () => getConfig().oxideProfile.portal.toLowerCase()
const changes = createExternalState(0)
const changed = () => changes.set(changes.get() + 1)
// Accounts whose saved runs were read this page, so the lock can be trusted.
const checked = createExternalState<ReadonlySet<string>>(new Set())
const shownMain = createExternalState<{ account: string; main: bigint } | undefined>(undefined)
// Storage shows a write before it is saved: a release reads as held until it is, and a failed one stays held.
const releasing = new Map<string, { lock: UpgradeLock; saved: Promise<void> }>()

export function upgradeLock(account: string): UpgradeLock {
  const pending = releasing.get(account.toLowerCase())
  if (pending) return pending.lock
  const raw = walletStorage.getItem(lockKey(account))
  const lock = raw ? (JSON.parse(raw) as { portal: string; main?: string }) : undefined
  if (lock?.portal === pinned())
    return { state: "held", main: lock.main === undefined ? undefined : BigInt(lock.main) }
  if (walletStorage.getItem(versionKey(account)) === pinned()) return { state: "released" }
  return { state: "pending" }
}

/** Takes the lock before an upgrade sends anything; a lock already held keeps its figure. */
export async function acquireUpgradeLock(account: string, main?: bigint): Promise<void> {
  if (upgradeLock(account).state === "held") return
  await walletStorage.commitItem(
    lockKey(account),
    JSON.stringify({ portal: pinned(), main: main?.toString() }),
  )
  changed()
}

/** The account is fully upgraded here: the lock opens and the account is current. */
export function releaseUpgradeLock(account: string): Promise<void> {
  const id = account.toLowerCase()
  const pending = releasing.get(id)
  if (pending) return pending.saved
  const lock = upgradeLock(account)
  if (lock.state === "released") return Promise.resolve()
  const saved = walletStorage
    .commitTransaction([
      [lockKey(account), null],
      [versionKey(account), pinned()],
    ])
    .finally(() => {
      releasing.delete(id)
      changed()
    })
  releasing.set(id, { lock, saved })
  return saved
}

/**
 * Takes the lock, with no figure, for a run on this deployment that an older build started and
 * left unfinished, then marks the lock as read for this page. A failed read leaves it unread.
 */
export async function checkUpgradeLock(account: string): Promise<void> {
  const prefix = `metadata-migration/${pinned()}/`
  for (const run of await UpgradeActivity.get(webStorage).runs()) {
    if (!run.toLowerCase().startsWith(prefix)) continue
    const raw = await webStorage.getItem(run)
    const record = raw ? (JSON.parse(raw) as MetadataMigrationRecord) : undefined
    if (record && record.phase !== "done") {
      await acquireUpgradeLock(account)
      break
    }
  }
  checked.set(new Set([...checked.get(), account.toLowerCase()]))
}

/** Home's Main figure while it is shown, so an upgrade's start can hold it. */
export function showHomeMain(account: string, main: bigint | undefined): void {
  shownMain.set(main === undefined ? undefined : { account: account.toLowerCase(), main })
}

export function homeMain(account: string): bigint | undefined {
  const shown = shownMain.get()
  return shown?.account === account.toLowerCase() ? shown.main : undefined
}

/** The account's lock, and whether this page has read its saved runs yet. The demo is never locked. */
export function useUpgradeLock(account: string | undefined): UpgradeLock & { checked: boolean } {
  useSyncExternalStore(changes.subscribe, changes.get)
  const read = useSyncExternalStore(checked.subscribe, checked.get)
  if (!account || isDemoMode()) return { state: "pending", checked: true }
  return { ...upgradeLock(account), checked: read.has(account.toLowerCase()) }
}
