import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { EngineState, KeptAccount, PasskeySignature } from "../protocol"

/** A message to the app, and its reply. Text bodies, so the app reads what the engine wrote. */
export type AppChannel = (message: { kind: string; body?: string }) => Promise<unknown>

/** Posts a state to the app, as JSON text. */
export function nativeHost(app: AppChannel): (state: EngineState) => void {
  return (state) => void bestEffort("unknown", app({ kind: "state", body: JSON.stringify(state) }))
}

/** Posts a batch of Store values to the app, as JSON text. */
export function nativeStores(app: AppChannel): (values: string) => void {
  return (values) => void bestEffort("unknown", app({ kind: "stores", body: values }))
}

/**
 * Tells the app that the page's work began, with true, and that the last of it ended, so the app
 * holds background time in between (docs/mobile/README.md, "Leaving the app").
 */
export function nativeHold(app: AppChannel): (held: boolean) => void {
  return (held) => void bestEffort("unknown", app({ kind: "work", body: held ? "start" : "end" }))
}

/** What the app is, which the page's usage data and error reports name. */
export interface AppRelease {
  platform: "ios" | "android"
  /** The version the stores show, such as `1.0.0`. */
  version: string
  /** The build number: the minute it was built, as iOS and Android each write it. */
  build: string
}

/** Asks the app what it is. */
export function nativeRelease(app: AppChannel): () => Promise<AppRelease> {
  return async () => {
    // The app replies with JSON text.
    const reply = JSON.parse(String(await app({ kind: "app" }))) as AppRelease
    if (
      (reply.platform !== "ios" && reply.platform !== "android") ||
      !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(reply.version) ||
      !/^\d{1,16}$/.test(reply.build)
    )
      throw new WalletError(
        "invariant",
        "the app's release is not a platform, a version and a build",
      )
    return reply
  }
}

/** The signed-in passkey's signature over `hash`, or nothing when the user closed its sheet. */
export type NativeSign = (hash: Uint8Array) => Promise<PasskeySignature | undefined>

/** The app's signer (docs/mobile/README.md, "Signing a payment"). */
export function nativeSign(app: AppChannel): NativeSign {
  return async (hash) => {
    const reply = await app({ kind: "sign", body: Buffer.from(hash).toString("hex") })
    // The app replies with JSON text: `null` for a closed sheet.
    return (JSON.parse(String(reply)) as PasskeySignature | null) ?? undefined
  }
}

/** The key the engine encrypts its stores with, which the app keeps on the phone. */
export interface StoreKey {
  /** The key's 32 bytes. The app makes it on the first read. */
  read(): Promise<Uint8Array>
  /** Deletes the key, so nothing can read what the stores held under it. */
  forget(): Promise<void>
}

/** The app's store key (docs/mobile/README.md, "Where keys rest"). */
export function nativeStoreKey(app: AppChannel): StoreKey {
  return {
    async read() {
      // The app replies with the key as hex text.
      const reply = await app({ kind: "storeKey" })
      if (typeof reply !== "string" || !/^[0-9a-f]{64}$/i.test(reply))
        throw new WalletError("invariant", "the app's store key is not 32 bytes of hex")
      return Uint8Array.from(reply.match(/../g)!, (byte) => parseInt(byte, 16))
    },
    async forget() {
      await app({ kind: "forgetStoreKey" })
    },
  }
}

/** Where the app keeps the signed-in account's key, so a launch opens it without its passkey. */
export interface AccountKeeper {
  /** Keeps `account` in place of any other. Rejects on a phone with no screen lock, which keeps none. */
  keep(account: KeptAccount): Promise<void>
  /** Deletes it, so no launch opens the account without its passkey. */
  forget(): Promise<void>
}

/**
 * The app's keeper (docs/mobile/README.md, "Where keys rest"). The app hands the key back itself,
 * with the `reopen` request.
 */
export function nativeKeeper(app: AppChannel): AccountKeeper {
  return {
    async keep(account) {
      await app({ kind: "keepAccount", body: JSON.stringify(account) })
    },
    async forget() {
      await app({ kind: "forgetAccount" })
    },
  }
}
