/**
 * Which account's namespace `WebStorageAdapter` writes under. The id is
 * `sha256("zk.money/storage-id" || msk)`: a public identifier that follows the
 * master secret, so it is stable across rollup migration (new address) and
 * passkey rotation (new credential). Set when the MSK is committed, cleared on
 * logout. Global (unprefixed) keys by design. No-ops without `localStorage`.
 */
const ID_KEY = "webwallet.storageId"
const CREDENTIAL_KEY = "webwallet.credentialId"
const DOMAIN = new TextEncoder().encode("zk.money/storage-id")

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

export function clearActiveStorage(): void {
  store()?.removeItem(ID_KEY)
  store()?.removeItem(CREDENTIAL_KEY)
}

export async function storageIdFromSecret(msk: Uint8Array): Promise<string> {
  const preimage = new Uint8Array([...DOMAIN, ...msk])
  const digest = await crypto.subtle.digest("SHA-256", preimage)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
}
