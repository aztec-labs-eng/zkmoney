import { memoryStore, type ReadonlyStore } from "../store/store"

/** The passkey a sign-in or a sign-up answered with, as its answer showed it. */
export interface SignedInPasskey {
  /** base64url. */
  credentialId: string
  /** Its key on the account, as 64-byte hex. */
  pubkeyHex: string
  role: "sign-up" | "backup"
  /** The authenticator's backup-eligible flag: the passkey syncs to the person's other devices. */
  backupEligible: boolean
  /** The authenticator model, known only where this device created the passkey. */
  aaguid?: string
  /** Every key installed on the account when it signed in, as 64-byte hex. */
  passkeys: readonly string[]
}

export interface SignedInPasskeyStore extends ReadonlyStore<SignedInPasskey | undefined> {
  /** A sign-in or a sign-up opened the account with `passkey`. */
  signedIn(passkey: SignedInPasskey): void
}

/** The signed-in passkey's facts, kept in page memory: they start empty, and a sign-in fills them. */
export function signedInPasskey(): SignedInPasskeyStore {
  const store = memoryStore<SignedInPasskey | undefined>(undefined)
  return {
    ...store.readonly,
    signedIn: (passkey) => store.set(passkey),
  }
}
