/**
 * This browser's device keys: the session tuple, the identity, the passkey identity map, the local
 * settings and the e2e build's create request. They sit beside the accounts' namespaces in the
 * rollup's wallet database and keep the keys older builds wrote. Reads take the saved value; writes
 * commit through the page's `Database`, so a failed write rejects and changes nothing.
 */
import {
  CONFIG_STORAGE_KEY_PREFIX,
  LOCAL_CONFIG_DEFAULTS,
  type LocalConfig,
} from "@obsidion/core/constants"
import { openDatabase, type Database, type ReadonlyStore, type Write } from "@obsidion/front-core"
import { bindAnalyticsConsent } from "../../lib/analytics"
import { PASSKEY_IDENTITY_MAP_KEY, WEB_STORAGE_PREFIX } from "./storageKeys"
import { opfsBackend, walletStorage } from "./walletStorage"

const setting = (key: keyof LocalConfig) => WEB_STORAGE_PREFIX + CONFIG_STORAGE_KEY_PREFIX + key

export const DEVICE_KEYS = {
  storageId: "webwallet.storageId",
  credentialId: "webwallet.credentialId",
  msk: "webwallet.msk",
  identity: "webwallet.identity",
  passkeyMap: WEB_STORAGE_PREFIX + PASSKEY_IDENTITY_MAP_KEY,
  analyticsConsent: setting("analyticsConsent"),
  allowNonContactRequests: setting("allowNonContactRequests"),
  lastCreateRequest: "webwallet.e2e.lastCreateRequest",
} as const

export type DeviceKey = keyof typeof DEVICE_KEYS

let database: Database | undefined

/** The page's one `Database` over the wallet database: its writes run one at a time. */
export const pageDatabase = (): Database => (database ??= openDatabase(opfsBackend))

/** A device key as saved; a write still committing is not seen. */
export const readDeviceKey = (key: DeviceKey): string | null =>
  walletStorage.getCommitted(DEVICE_KEYS[key])

/** Stages device keys in `w`; null removes one. */
export function stageDeviceKeys(w: Write, values: Partial<Record<DeviceKey, string | null>>): void {
  for (const [key, value] of Object.entries(values) as [DeviceKey, string | null][]) {
    if (value === null) w.remove(DEVICE_KEYS[key])
    else w.put(DEVICE_KEYS[key], value)
  }
}

/** Commits device keys as one transaction. */
export const writeDeviceKeys = (values: Partial<Record<DeviceKey, string | null>>) =>
  pageDatabase().write(async (w) => stageDeviceKeys(w, values))

/** Saves a local setting. */
export const saveSetting = <K extends keyof LocalConfig>(key: K, value: LocalConfig[K]) =>
  writeDeviceKeys({ [key]: JSON.stringify(value) })

/** The device keys the page renders from. */
export interface DeviceState {
  storageId: string | null
  analyticsConsent: boolean
  /** The consent question was answered: a decline saves `false`. */
  consentAsked: boolean
  allowNonContactRequests: boolean
}

const WATCHED: ReadonlySet<string> = new Set([
  DEVICE_KEYS.storageId,
  DEVICE_KEYS.analyticsConsent,
  DEVICE_KEYS.allowNonContactRequests,
])

/** A saved setting, or its default when absent or of another type. */
function decode<K extends keyof LocalConfig>(key: K, raw: string | null): LocalConfig[K] {
  if (raw === null) return LOCAL_CONFIG_DEFAULTS[key]
  try {
    const value: unknown = JSON.parse(raw)
    return typeof value === typeof LOCAL_CONFIG_DEFAULTS[key]
      ? (value as LocalConfig[K])
      : LOCAL_CONFIG_DEFAULTS[key]
  } catch {
    return LOCAL_CONFIG_DEFAULTS[key]
  }
}

let last: { raw: string; state: DeviceState } | undefined

/** The saved device state, the same object until one of its keys commits a new value. */
export const deviceState: ReadonlyStore<DeviceState> = {
  get() {
    const values = [...WATCHED].map((key) => walletStorage.getCommitted(key))
    const raw = JSON.stringify(values)
    if (last?.raw !== raw) {
      const consent = readDeviceKey("analyticsConsent")
      last = {
        raw,
        state: {
          storageId: readDeviceKey("storageId"),
          analyticsConsent: decode("analyticsConsent", consent),
          consentAsked: consent !== null,
          allowNonContactRequests: decode(
            "allowNonContactRequests",
            readDeviceKey("allowNonContactRequests"),
          ),
        },
      }
    }
    return last.state
  },
  subscribe: (listener) =>
    walletStorage.onCommit((ops) => {
      if (ops.some(([key]) => WATCHED.has(key))) listener()
    }),
}

/** Binds the consent saved now: a boot failure is reported after the wallet database may close. */
export function bindSavedConsent(): void {
  const { analyticsConsent } = deviceState.get()
  bindAnalyticsConsent(() => analyticsConsent)
}
