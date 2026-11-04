/**
 * The active rollup, which names the wallet database, and the `localStorage` side of the wallet:
 * device keys, this browser's rather than a rollup's. `resolveBootConfig` sets the rollup once;
 * reading it before then is a boot-order bug and throws. Device keys no-op without `localStorage`.
 */
/** The demo boot's rollup: no profile can carry it, so its database is no real rollup's. */
export const DEMO_ROLLUP = "demo"

/** Keys about this browser rather than a rollup: never prefixed, never removed as old wallet state. */
export const DEVICE_KEYS: ReadonlySet<string> = new Set([
  "zkm_bid",
  "zkm_sid",
  "zkm_rid",
  "webwallet.hide-balances",
  "webwallet.hide-deposit-privacy-disclaimer",
  "webwallet.hide-paylink-info",
  "webwallet.hide-withdraw-privacy-disclaimer",
  "webwallet.local-passkey-hint-shown",
  "webwallet.local-refusals",
  "webwallet.passkey-names",
  "webwallet.ticket-intro-seen",
  "webwallet.passkeyEnv",
  "webwallet.handoff",
  // Older builds' payment holds: the page's device state carries them into the database once.
  "webwallet.unresolved-payments",
  // Read before the profile names a rollup, and a user's node choice outlives a roll.
  "webwallet.endpoints",
  // The signup analytics' channel and source, kept an hour.
  "webwallet.attribution",
  // An invite link's code, until the signup it brought names its inviter.
  "webwallet.inbound-invite",
])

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
