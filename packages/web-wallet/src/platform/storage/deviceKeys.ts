/**
 * This browser's device keys: the session tuple, the passkey identity map, the local settings, the
 * ticket signups and spent tickets, the request payments held, and the e2e build's create request
 * and parked deposits. They sit beside the accounts' namespaces in the rollup's wallet database and
 * keep the keys older builds wrote. Writes commit through the page's `Database`, so a failed write
 * rejects and changes nothing.
 */
import {
  CONFIG_STORAGE_KEY_PREFIX,
  LOCAL_CONFIG_DEFAULTS,
  type LocalConfig,
} from "@obsidion/core/constants"
import { memoryStore, type Database, type ReadonlyStore, type Write } from "@obsidion/front-core"
import { deviceStorage } from "./rollupStorage"
import { walletStoreIsPersistent } from "./walletStorage"
import { PASSKEY_IDENTITY_MAP_KEY, WEB_STORAGE_PREFIX } from "./storageKeys"

const setting = (key: keyof LocalConfig) => WEB_STORAGE_PREFIX + CONFIG_STORAGE_KEY_PREFIX + key

export const DEVICE_KEYS = {
  storageId: "webwallet.storageId",
  credentialId: "webwallet.credentialId",
  msk: "webwallet.msk",
  passkeyMap: WEB_STORAGE_PREFIX + PASSKEY_IDENTITY_MAP_KEY,
  analyticsConsent: setting("analyticsConsent"),
  allowNonContactRequests: setting("allowNonContactRequests"),
  lastCreateRequest: "webwallet.e2e.lastCreateRequest",
  ticketSpent: "obsidion.ticket-spent",
  pendingDeposits: "webwallet.pendingDeposits",
  unresolvedPayments: "webwallet.unresolved-payments",
} as const

/** Request payments held, by `<network>:<payee>`: each may still be on its way. */
export type UnresolvedPayments = ReadonlyMap<string, { at: number; submission: string }>

/** A ticket signup's key: one per relying party and link. */
export const TICKET_SIGNUP_PREFIX = "obsidion.ticket-signup.account:"

export type DeviceKey = keyof typeof DEVICE_KEYS

/** Stages device keys in `w`; null removes one. */
export function stageDeviceKeys(w: Write, values: Partial<Record<DeviceKey, string | null>>): void {
  for (const [key, value] of Object.entries(values) as [DeviceKey, string | null][]) {
    if (value === null) w.remove(DEVICE_KEYS[key])
    else w.put(DEVICE_KEYS[key], value)
  }
}

/** Commits device keys as one transaction. */
export const writeDeviceKeys = (db: Database, values: Partial<Record<DeviceKey, string | null>>) =>
  db.write(async (w) => stageDeviceKeys(w, values))

/** Saves a local setting. */
export const saveSetting = <K extends keyof LocalConfig>(
  db: Database,
  key: K,
  value: LocalConfig[K],
) => writeDeviceKeys(db, { [key]: JSON.stringify(value) })

/** The device keys as saved; null for an absent key. */
type Saved = Record<DeviceKey, string | null>

const HELD = Object.keys(DEVICE_KEYS) as DeviceKey[]
const HELD_BY_KEY: ReadonlyMap<string, DeviceKey> = new Map(HELD.map((k) => [DEVICE_KEYS[k], k]))
const NOTHING_SAVED = Object.fromEntries(HELD.map((k) => [k, null])) as Saved

/** The device keys as saved, with the settings decoded. */
export type DeviceState = Omit<Saved, keyof LocalConfig | "unresolvedPayments"> & {
  analyticsConsent: boolean
  /** The consent question was answered: a decline saves `false`. */
  consentAsked: boolean
  allowNonContactRequests: boolean
  /** The saved ticket signups, by key. */
  ticketSignups: ReadonlyMap<string, string>
  unresolvedPayments: UnresolvedPayments
  /** Set once `load` read the saved keys: before then nothing here is known. */
  loaded: boolean
}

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

/** Saved holds that do not parse hold nothing, as older builds read them. */
function payments(raw: string | null): UnresolvedPayments {
  try {
    const parsed: unknown = raw === null ? {} : JSON.parse(raw)
    return new Map(parsed && typeof parsed === "object" ? Object.entries(parsed) : [])
  } catch {
    return new Map()
  }
}

const stateOf = (
  saved: Saved,
  ticketSignups: ReadonlyMap<string, string>,
  loaded: boolean,
): DeviceState => ({
  ...saved,
  analyticsConsent: decode("analyticsConsent", saved.analyticsConsent),
  consentAsked: saved.analyticsConsent !== null,
  allowNonContactRequests: decode("allowNonContactRequests", saved.allowNonContactRequests),
  ticketSignups,
  unresolvedPayments: payments(saved.unresolvedPayments),
  loaded,
})

/** The page's device keys: read once by `load`, then kept current by each commit's writes. */
export interface Device extends ReadonlyStore<DeviceState> {
  /**
   * Reads the saved keys at its turn among the database's writes, so it sees every earlier commit
   * and a later one lands over it. The page awaits it once the wallet database opens.
   */
  load(): Promise<void>
}

/** `durable`: whether `db` outlives the page; only then does `load` drop what it carried. */
export function deviceState(db: Database, durable = walletStoreIsPersistent): Device {
  let saved = NOTHING_SAVED
  let signups: ReadonlyMap<string, string> = new Map()
  let loaded = false
  const state = memoryStore(stateOf(saved, signups, loaded))
  db.onCommit((ops) => {
    const next = { ...saved }
    const nextSignups = new Map(signups)
    let changed = false
    for (const [key, value] of ops) {
      const held = HELD_BY_KEY.get(key)
      if (held) next[held] = value
      else if (key.startsWith(TICKET_SIGNUP_PREFIX)) {
        if (value === null) nextSignups.delete(key)
        else nextSignups.set(key, value)
      } else continue
      changed = true
    }
    if (changed) state.set(stateOf((saved = next), (signups = nextSignups), loaded))
  })
  return {
    ...state.readonly,
    async load() {
      const older = olderPayments()
      let carried = false
      await db.write(async (w) => {
        const values = await w.getMany(HELD.map((k) => DEVICE_KEYS[k]))
        saved = Object.fromEntries(HELD.map((k, i) => [k, values[i] ?? null])) as Saved
        const merged = older === null ? undefined : withOlder(saved.unresolvedPayments, older)
        if (merged !== undefined) {
          carried = true
          if (merged !== null && merged !== saved.unresolvedPayments) {
            w.put(DEVICE_KEYS.unresolvedPayments, merged)
            saved = { ...saved, unresolvedPayments: merged }
          }
        }
        signups = new Map(await db.range(TICKET_SIGNUP_PREFIX))
        loaded = true
      })
      // Published once the read, and any carry, committed.
      state.set(stateOf(saved, signups, loaded))
      // An in-memory database forgets what it carried, so the older key stays for the next load.
      if (carried && durable()) dropOlderPayments()
    },
  }
}

/**
 * The saved holds with older builds' added, those saved winning; undefined when the saved ones do
 * not parse, so neither copy is touched.
 */
function withOlder(saved: string | null, older: string): string | null | undefined {
  let into: Record<string, unknown>
  try {
    into = saved === null ? {} : (JSON.parse(saved) as Record<string, unknown>)
  } catch {
    return undefined
  }
  const add = Object.fromEntries(payments(older))
  const merged = { ...add, ...into }
  return Object.keys(merged).length === Object.keys(into).length ? saved : JSON.stringify(merged)
}

/** The holds older builds kept in `localStorage`, carried into the database once. */
function olderPayments(): string | null {
  try {
    return deviceStorage.getItem(DEVICE_KEYS.unresolvedPayments)
  } catch {
    return null
  }
}

function dropOlderPayments(): void {
  try {
    deviceStorage.removeItem(DEVICE_KEYS.unresolvedPayments)
  } catch (err) {
    console.warn("[device] the older payment holds stay until the next load", err)
  }
}
