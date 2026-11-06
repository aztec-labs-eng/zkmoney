import { WalletError } from "@obsidion/core/errors"

/**
 * The active rollup, which names the wallet database, and the `localStorage` side of the wallet:
 * device keys, this browser's rather than a rollup's. `resolveBootConfig` sets the rollup once;
 * reading it before then is a boot-order bug and throws. Device keys no-op without `localStorage`.
 */
/** The demo boot's rollup: no profile can carry it, so its database is no real rollup's. */
export const DEMO_ROLLUP = "demo"

/**
 * The keys this build keeps in `localStorage`, each read before any wallet database opens: a user's
 * node choice, which outlives a roll; the analytics base id; the signup's channel and source, kept
 * an hour; and an invite link's code, until the signup it brought names its inviter.
 */
export const DEVICE_STORAGE_KEYS = [
  "webwallet.endpoints",
  "zkm_bid",
  "webwallet.attribution",
  "webwallet.inbound-invite",
] as const
export type DeviceStorageKey = (typeof DEVICE_STORAGE_KEYS)[number]

/** One active rollup per page, shared by every instance of this module. */
const PARTITION_STATE = Symbol.for("zk.money/rollup-partition")
type PartitionState = { version?: string }
// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
const state: PartitionState = ((globalThis as { [PARTITION_STATE]?: PartitionState })[
  PARTITION_STATE
] ??= {})

const storage = () => (typeof localStorage === "undefined" ? undefined : localStorage)

export function setActiveRollup(version: string): void {
  state.version = version
}

export function activeRollup(): string {
  if (!state.version) {
    throw new WalletError(
      "invariant",
      "rollup partition read before resolveBootConfig() — the wallet boots from a config profile, " +
        "and no partition exists until it has resolved.",
    )
  }
  return state.version
}

export function __resetActiveRollupForTests(): void {
  delete state.version
}

/** Unprefixed access to {@link DEVICE_STORAGE_KEYS}. */
export const deviceStorage = {
  getItem: (key: DeviceStorageKey): string | null => storage()?.getItem(key) ?? null,
  setItem: (key: DeviceStorageKey, value: string): void => storage()?.setItem(key, value),
  removeItem: (key: DeviceStorageKey): void => storage()?.removeItem(key),
}
