/**
 * The active session's pointers and cache, the tab's binding to them, and the hand-off material
 * the campaign bridge leaves for a hand-off to take.
 *
 * The storage id is `sha256("zk.money/storage-id" || msk)`: a public identifier that follows the
 * master secret, so it is stable across rollup migration (new address). The pointers name the
 * account whose namespace `WebStorageAdapter` writes under and the passkey the session was entered
 * with. The cache holds the master key itself, in the clear (an accepted risk), so a reload or a
 * new tab opens without a passkey ceremony. Global (unprefixed) keys by design. No-ops without
 * `localStorage`.
 *
 * Adapters never read the pointers per call: every tab binds its session once, in the boot path,
 * and changes it only through its own commit or sign-out, so another tab flipping the pointers can
 * never retarget this tab's writes or wipes before the storage event reaches it.
 */
import { withWebLock } from "./webLock"

const ID_KEY = "webwallet.storageId"
const CREDENTIAL_KEY = "webwallet.credentialId"
const MSK_KEY = "webwallet.msk"
const HANDOFF_KEY = "webwallet.handoff"
const HANDOFF_LOCK = "webwallet.handoff"
const DOMAIN = new TextEncoder().encode("zk.money/storage-id")

export const SESSION_POINTER_KEYS: readonly string[] = [ID_KEY, CREDENTIAL_KEY]

const store = () => (typeof localStorage === "undefined" ? undefined : localStorage)

export function getActiveStorageId(): string | null {
  return store()?.getItem(ID_KEY) ?? null
}

export function setActiveStorageId(id: string): void {
  store()?.setItem(ID_KEY, id)
}

/** The passkey the active session was entered with — refresh-unlock asserts against it. */
export function getActiveCredentialId(): string | null {
  return store()?.getItem(CREDENTIAL_KEY) ?? null
}

export function setActiveCredentialId(id: string): void {
  store()?.setItem(CREDENTIAL_KEY, id)
}

/** "This browser has no session": both pointers and the cached key go together. */
export function clearActiveStorage(): void {
  store()?.removeItem(ID_KEY)
  store()?.removeItem(CREDENTIAL_KEY)
  store()?.removeItem(MSK_KEY)
}

export async function storageIdFromSecret(msk: Uint8Array): Promise<string> {
  const preimage = new Uint8Array([...DOMAIN, ...msk])
  const digest = await crypto.subtle.digest("SHA-256", preimage)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
}

/** The cached master key, bound to the session it was committed under. `msk` is 0x-prefixed hex. */
export type CachedMsk = { v: 1; storageId: string; credentialId: string; msk: string }

const isHex32 = (value: unknown) => typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value)

/** The cache as stored, or null when absent; a blob this wallet did not write is removed. */
export function readCachedMsk(): CachedMsk | null {
  const raw = store()?.getItem(MSK_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<CachedMsk>
    if (
      parsed.v === 1 &&
      typeof parsed.storageId === "string" &&
      typeof parsed.credentialId === "string" &&
      isHex32(parsed.msk)
    ) {
      return {
        v: 1,
        storageId: parsed.storageId,
        credentialId: parsed.credentialId,
        msk: parsed.msk as string,
      }
    }
  } catch {
    // Not JSON: handled below like any other unusable blob.
  }
  store()?.removeItem(MSK_KEY)
  return null
}

export function writeCachedMsk(cache: CachedMsk): void {
  store()?.setItem(MSK_KEY, JSON.stringify(cache))
}

export function clearCachedMsk(): void {
  store()?.removeItem(MSK_KEY)
}

/** The session this tab writes under; a demo seed has a key but no passkey. */
export type SessionBinding = { storageId: string; credentialId: string | null }

const UNINITIALIZED = Symbol("uninitialized")
let binding: SessionBinding | null | typeof UNINITIALIZED = UNINITIALIZED

const isDevOrTest = () => import.meta.env.DEV || import.meta.env.MODE === "test"

/** Point every adapter at `session` (null: no account, global keys only). */
export function bindSession(session: SessionBinding | null): void {
  binding = session
}

/** Bind from the pointers as they stand; the boot path calls this once before anything scoped runs. */
export function bindSessionFromPointers(): SessionBinding | null {
  const storageId = getActiveStorageId()
  const session = storageId ? { storageId, credentialId: getActiveCredentialId() } : null
  bindSession(session)
  return session
}

/**
 * The bound session. A read before the boot path bound it is an ordering bug: it throws where
 * developers and tests would see it, and falls back to the pointers in production so a user is
 * never stranded on it.
 */
export function boundSession(): SessionBinding | null {
  if (binding !== UNINITIALIZED) return binding
  if (isDevOrTest()) {
    throw new Error("storage read before the session binding was initialised (initSessionBinding)")
  }
  const storageId = getActiveStorageId()
  return storageId ? { storageId, credentialId: getActiveCredentialId() } : null
}

export function isSessionBindingInitialized(): boolean {
  return binding !== UNINITIALIZED
}

/** Tests only: back to "no account", or to the never-initialised state. */
export function __resetSessionBindingForTests(state: "none" | "uninitialized" = "none"): void {
  binding = state === "none" ? null : UNINITIALIZED
}

/**
 * Key material the campaign bridge wrote for a hand-off: the passkey it derived from and every
 * PRF candidate it evaluated, as 0x-prefixed hex. `derivedAt` is the campaign's own stamp, stored
 * as received, so a re-post cannot refresh it. It never touches the active pointers; only a
 * hand-off naming its credential takes it, once.
 */
export type HandoffMaterial = {
  v: 1
  derivedAt: number
  rpId: string
  credentialId: string
  pubkeyHex: string
  candidates: { first?: string; second?: string }
}

/** Material older than this at the attempt is refused unread. */
export const HANDOFF_MAX_AGE_MS = 10 * 60_000
/** A stamp further in the future than this is refused: a wrong clock, not a fresh ceremony. */
export const HANDOFF_FUTURE_SKEW_MS = 60_000

const isHex = (value: unknown, bytes: number) =>
  typeof value === "string" && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(value)

/** The material as stored, or null when absent; a blob of another shape is removed. */
export function readHandoffMaterial(): HandoffMaterial | null {
  const raw = store()?.getItem(HANDOFF_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<HandoffMaterial>
    const candidates = parsed.candidates ?? {}
    const first = isHex(candidates.first, 32) ? candidates.first : undefined
    const second = isHex(candidates.second, 32) ? candidates.second : undefined
    if (
      parsed.v === 1 &&
      typeof parsed.derivedAt === "number" &&
      typeof parsed.rpId === "string" &&
      typeof parsed.credentialId === "string" &&
      isHex(parsed.pubkeyHex, 64) &&
      (first || second)
    ) {
      return {
        v: 1,
        derivedAt: parsed.derivedAt,
        rpId: parsed.rpId,
        credentialId: parsed.credentialId,
        pubkeyHex: parsed.pubkeyHex as string,
        candidates: { ...(first ? { first } : {}), ...(second ? { second } : {}) },
      }
    }
  } catch {
    // Not JSON: handled below like any other unusable blob.
  }
  store()?.removeItem(HANDOFF_KEY)
  return null
}

export function writeHandoffMaterial(material: HandoffMaterial): void {
  store()?.setItem(HANDOFF_KEY, JSON.stringify(material))
}

export function clearHandoffMaterial(): void {
  store()?.removeItem(HANDOFF_KEY)
}

/**
 * Take the material for `credentialId` under `rpId`, removing it so no second tab can. Material
 * for another credential stays for the hand-off it belongs to; material for another RP, or with
 * a stamp that is not a safe integer, older than ten minutes, or more than a minute ahead, is
 * removed unread.
 */
export function takeHandoffMaterial(
  credentialId: string,
  rpId: string,
  now: number = Date.now(),
): Promise<HandoffMaterial | null> {
  return withWebLock(HANDOFF_LOCK, async () => {
    const material = readHandoffMaterial()
    if (!material) return null
    if (material.rpId !== rpId) {
      clearHandoffMaterial()
      return null
    }
    if (material.credentialId !== credentialId) return null
    const age = now - material.derivedAt
    if (
      !Number.isSafeInteger(material.derivedAt) ||
      age > HANDOFF_MAX_AGE_MS ||
      age < -HANDOFF_FUTURE_SKEW_MS
    ) {
      clearHandoffMaterial()
      return null
    }
    clearHandoffMaterial()
    return material
  })
}

/**
 * Take the material, waiting up to `waitMs` for the bridge's write if it is not there yet. The
 * storage listener is armed before the first read, so a write landing between the two is seen.
 * Listener and timer are released on every exit.
 */
export function awaitHandoffMaterial(
  credentialId: string,
  rpId: string,
  waitMs: number,
): Promise<HandoffMaterial | null> {
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === HANDOFF_KEY) attempt()
    }
    const finish = (material: HandoffMaterial | null) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (typeof window !== "undefined") window.removeEventListener("storage", onStorage)
      resolve(material)
    }
    const attempt = () =>
      void takeHandoffMaterial(credentialId, rpId).then((material) => {
        if (material) finish(material)
      })
    if (typeof window !== "undefined") window.addEventListener("storage", onStorage)
    void takeHandoffMaterial(credentialId, rpId).then((material) => {
      if (material || settled) return finish(material)
      if (waitMs <= 0) return finish(null)
      timer = setTimeout(() => finish(null), waitMs)
    })
  })
}
