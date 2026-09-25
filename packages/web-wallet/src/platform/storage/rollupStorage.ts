/**
 * The `localStorage` side of wallet state. Builds before the wallet database kept every
 * wallet-state key under `rollup.<version>.<key>`; `walletStorage.ts` imports a rollup's partition
 * on its first boot and the keys live in its database from then on. What stays here: device keys
 * (this browser's, not a rollup's), the sweep that moves unprefixed keys from even older builds
 * into a partition, the per-rollup import markers, and the partition accessors the Google sign-in
 * relay still uses. The active rollup is set once by `resolveBootConfig`; a partitioned read before
 * that is a boot-order bug and throws. No-ops without `localStorage`.
 */
import { Network } from "@obsidion/core/constants"

const PREFIX = "rollup."
export const MIGRATION_LOCK = "webwallet.storage-migration"
/** The demo boot's partition: no profile can carry it, and it reaches into no other. */
export const DEMO_ROLLUP = "demo"

/** Keys about this browser rather than a rollup: never prefixed, never adopted. */
export const DEVICE_KEYS: ReadonlySet<string> = new Set([
  "zkm_bid",
  "zkm_sid",
  "zkm_rid",
  "webwallet.hide-balances",
  "webwallet.hide-deposit-privacy-disclaimer",
  "webwallet.hide-one-time-address-warning",
  "webwallet.hide-withdraw-privacy-disclaimer",
  "webwallet.passkeyEnv",
  "webwallet.handoff",
  // Read before the profile names a rollup, and a user's node choice outlives a roll.
  "webwallet.endpoints",
])

/**
 * The rollup that was live when partitioning shipped: pre-partition keys carry no marker, so this
 * is where they belong. Absent for sandbox, which adopts into the active partition.
 */
export const PRE_PARTITION_ROLLUP: Partial<Record<Network, string>> = {
  [Network.MAINNET]: "4248422647",
  [Network.TESTNET]: "1821665230",
}

const ADOPTED_FAMILIES = ["webwallet.", "obsidion.", "obsidion-google-callback"]
/** The cached master key never crosses the upgrade: the browser unlocks once instead. */
const DROPPED_ON_ADOPTION = new Set(["webwallet.msk"])
/** Left by builds that let wagmi persist its store; the wallet's wagmi config has none. */
const WAGMI_LEGACY_KEY = "wagmi.store"

/** One partition per page, shared by every instance of this module. */
const PARTITION_STATE = Symbol.for("zk.money/rollup-partition")
type PartitionState = { version?: string }
const state: PartitionState = ((globalThis as { [PARTITION_STATE]?: PartitionState })[
  PARTITION_STATE
] ??= {})

const storage = () => (typeof localStorage === "undefined" ? undefined : localStorage)

export function setActiveRollup(version: string): void {
  state.version = version
}

export function activeRollup(): string {
  if (!state.version) {
    throw new Error(
      "rollup partition read before resolveBootConfig() — the wallet boots from a config profile, " +
        "and no partition exists until it has resolved.",
    )
  }
  return state.version
}

export function __resetActiveRollupForTests(): void {
  delete state.version
}

export function rollupKey(key: string): string {
  return `${PREFIX}${activeRollup()}.${key}`
}

const versionOf = (physicalKey: string): string | undefined => {
  if (!physicalKey.startsWith(PREFIX)) return undefined
  const rest = physicalKey.slice(PREFIX.length)
  const dot = rest.indexOf(".")
  return dot === -1 ? undefined : rest.slice(0, dot)
}

export const rollupStorage = {
  getItem(key: string): string | null {
    const store = storage()
    return store ? store.getItem(rollupKey(key)) : null
  },
  setItem(key: string, value: string): void {
    storage()?.setItem(rollupKey(key), value)
  },
  removeItem(key: string): void {
    storage()?.removeItem(rollupKey(key))
  },
  /** The active partition's keys, prefix stripped. */
  keys(): string[] {
    const store = storage()
    if (!store) return []
    const prefix = rollupKey("")
    return Object.keys(store)
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length))
  },
  /** Remove `keys` from every partition, the active one included, and from the top level. */
  removeFromEveryPartition(keys: readonly string[]): void {
    const store = storage()
    if (!store) return
    if (activeRollup() === DEMO_ROLLUP) return
    for (const physical of Object.keys(store)) {
      const version = versionOf(physical)
      const name =
        version === undefined ? physical : physical.slice(PREFIX.length + version.length + 1)
      if (keys.includes(name)) store.removeItem(physical)
    }
  },
}

/** A rollup partition's keys and values, prefix stripped. */
export function partitionEntries(version: string): [string, string][] {
  const store = storage()
  if (!store) return []
  const prefix = `${PREFIX}${version}.`
  const entries: [string, string][] = []
  for (const physical of Object.keys(store)) {
    if (!physical.startsWith(prefix)) continue
    const value = store.getItem(physical)
    if (value !== null) entries.push([physical.slice(prefix.length), value])
  }
  return entries
}

export function removePartitionKeys(version: string, keys: readonly string[]): void {
  const store = storage()
  for (const key of keys) store?.removeItem(`${PREFIX}${version}.${key}`)
}

/**
 * Per-rollup record that the partition import ran. Named outside every family the sweep adopts,
 * in this build and in older ones, so no sweep can move it.
 */
const IMPORT_MARKER = "zkm_wallet_imported."
export type ImportMarker = "pending" | "done"

export function importMarker(version: string): ImportMarker | null {
  const value = storage()?.getItem(`${IMPORT_MARKER}${version}`)
  return value === "pending" || value === "done" ? value : null
}

export function clearImportMarker(version: string): void {
  storage()?.removeItem(`${IMPORT_MARKER}${version}`)
}

/** False when `localStorage` refuses the write (full); the import is resumable without it. */
export function setImportMarker(version: string, value: ImportMarker): boolean {
  try {
    storage()?.setItem(`${IMPORT_MARKER}${version}`, value)
    return true
  } catch (e) {
    console.warn(`[rollupStorage] could not record the ${value} import marker for ${version}:`, e)
    return false
  }
}

const assertDeviceKey = (key: string) => {
  if (!DEVICE_KEYS.has(key)) throw new Error(`${key} is not a device key`)
}

/** Unprefixed access for {@link DEVICE_KEYS} only. */
export const deviceStorage = {
  getItem(key: string): string | null {
    assertDeviceKey(key)
    return storage()?.getItem(key) ?? null
  },
  setItem(key: string, value: string): void {
    assertDeviceKey(key)
    storage()?.setItem(key, value)
  },
  removeItem(key: string): void {
    assertDeviceKey(key)
    storage()?.removeItem(key)
  },
}

/**
 * Move the keys an earlier build wrote at the top level into the pre-partition rollup's partition.
 * A key already present there wins and the top-level copy goes. Idempotent, so it runs every boot.
 * Each key is removed before it is written under its new name, so a full store needs no headroom;
 * a write that still fails (quota) puts the key back with the bytes it just freed and throws with
 * the key's name, leaving it and the rest in place; the caller fails the boot and a retry resumes.
 */
export function adoptLegacyKeys(network: Network): void {
  const store = storage()
  if (!store) return
  const target = PRE_PARTITION_ROLLUP[network] ?? activeRollup()
  for (const key of Object.keys(store)) {
    if (key.startsWith(PREFIX)) continue
    if (key === WAGMI_LEGACY_KEY) {
      store.removeItem(key)
      continue
    }
    if (DEVICE_KEYS.has(key) || !ADOPTED_FAMILIES.some((family) => key.startsWith(family))) continue
    const value = store.getItem(key)
    store.removeItem(key)
    if (DROPPED_ON_ADOPTION.has(key) || value === null) continue
    const to = `${PREFIX}${target}.${key}`
    if (store.getItem(to) !== null) continue
    try {
      store.setItem(to, value)
    } catch (e) {
      store.setItem(key, value)
      throw new Error(`could not move ${key} into the rollup partition: ${String(e)}`)
    }
  }
}
