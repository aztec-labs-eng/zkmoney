import { bestEffort, WalletError } from "@obsidion/core/errors"
import type {
  EngineState,
  KeptAccount,
  MadePhoneKey,
  PasskeySignature,
  PhoneKeyState,
} from "../protocol"

/** The handlers the app's web view installs for the page. */
export interface WebKitScope {
  webkit?: {
    messageHandlers?: {
      zkmEngine?: { postMessage(message: unknown): Promise<unknown> }
      /** One for each native prover the app was built with, named by its Aztec major. */
      [prover: `zkmProverV${string}`]:
        | {
            postMessage(
              message: string | { step: string; first: boolean } | { finish: true },
            ): Promise<unknown>
            /** Whether the app takes a proof's steps one at a time, as the PXE makes them. */
            streams?: boolean
          }
        | undefined
    }
  }
}

declare global {
  interface Window extends WebKitScope {}
}

/**
 * Posts a state to the app that hosts the page, through the handler its web view installs. The
 * state goes as JSON text, so the app reads what the page wrote. A plain browser has no host.
 */
export function nativeHost(scope: WebKitScope): ((state: EngineState) => void) | undefined {
  const handler = scope.webkit?.messageHandlers?.zkmEngine
  if (!handler) return undefined
  return (state) =>
    void bestEffort("unknown", handler.postMessage({ kind: "state", body: JSON.stringify(state) }))
}

/** Posts a batch of Store values to the app, as JSON text. A plain browser has no host. */
export function nativeStores(scope: WebKitScope): ((values: string) => void) | undefined {
  const handler = scope.webkit?.messageHandlers?.zkmEngine
  if (!handler) return undefined
  return (values) =>
    void bestEffort("unknown", handler.postMessage({ kind: "stores", body: values }))
}

/**
 * Tells the app that the page's work began, with true, and that the last of it ended, so the app
 * holds background time in between (internal-docs/mobile/README.md, "Leaving the app"). A plain browser has
 * no app.
 */
export function nativeHold(scope: WebKitScope): ((held: boolean) => void) | undefined {
  const handler = scope.webkit?.messageHandlers?.zkmEngine
  if (!handler) return undefined
  return (held) =>
    void bestEffort("unknown", handler.postMessage({ kind: "work", body: held ? "start" : "end" }))
}

/** What the app is, which the page's usage data and error reports name. */
export interface AppRelease {
  platform: "ios" | "android"
  /** The version the stores show, such as `1.0.0`. */
  version: string
  /** The build number: the minute it was built, as iOS and Android each write it. */
  build: string
}

/** Asks the app what it is. A plain browser has no app. */
export function nativeRelease(scope: WebKitScope): (() => Promise<AppRelease>) | undefined {
  const handler = scope.webkit?.messageHandlers?.zkmEngine
  if (!handler) return undefined
  return async () => {
    // The app replies with JSON text, as it takes the page's.
    const reply = JSON.parse(String(await handler.postMessage({ kind: "app" }))) as AppRelease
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

/** The app's signer (internal-docs/mobile/README.md, "Signing a payment"). A plain browser has none. */
export function nativeSign(scope: WebKitScope): NativeSign | undefined {
  const handler = scope.webkit?.messageHandlers?.zkmEngine
  if (!handler) return undefined
  return async (hash) => {
    const body = Buffer.from(hash).toString("hex")
    const reply = await handler.postMessage({ kind: "sign", body })
    // The app replies with JSON text, as it takes the page's: `null` for a closed sheet.
    return (JSON.parse(String(reply)) as PasskeySignature | null) ?? undefined
  }
}

/** The app's phone keys, one in each account's slot (`protocol/phoneKey.ts`). */
export interface PhoneKeyHost {
  /** Deletes the key `make` made, while the person's choice that made it still runs. */
  forget(): Promise<void>
  /** The phone key in `slot`, read with no prompt. */
  state(slot: string): Promise<PhoneKeyState>
  /**
   * Makes a phone key in `slot` with one Face ID glance or fingerprint, in place of the slot's
   * earlier key, or nothing when the person closed the prompt. The app makes one only while the
   * person's choice runs, and none in the empty slot.
   */
  make(slot: string): Promise<MadePhoneKey | undefined>
  /**
   * The signature over `hash` of the phone key in `slot`, or nothing when the person closed the
   * prompt. Throws `phoneKeyUnavailable()` while Face ID or the fingerprint check can't approve it,
   * such as in a lockout, which leaves the payment's one signature to the passkey.
   */
  sign(slot: string, hash: Uint8Array): ReturnType<NativeSign>
}

/** The phone can't approve its phone key now, so it made no signature (`isPhoneKeyUnavailable`). */
export const phoneKeyUnavailable = () =>
  new WalletError("invariant", "Face ID or the fingerprint check can't approve the phone key now", {
    data: { kind: "phoneKeyUnavailable" },
  })

/** Whether `e` is the phone's refusal to approve its phone key now (`phoneKeyUnavailable`). */
export const isPhoneKeyUnavailable = (e: unknown) =>
  e instanceof WalletError && e.code === "invariant" && e.data?.kind === "phoneKeyUnavailable"

/** The app's phone key. A plain browser has none. */
export function nativePhoneKey(scope: WebKitScope): PhoneKeyHost | undefined {
  const handler = scope.webkit?.messageHandlers?.zkmEngine
  if (!handler) return undefined
  // The app replies with JSON text, as it takes the page's: `null` for a closed prompt.
  const ask = async <T>(kind: string, body?: string): Promise<T | undefined> =>
    (JSON.parse(String(await handler.postMessage({ kind, body }))) as T | null) ?? undefined
  return {
    forget: async () => void (await ask("forgetPhoneKey")),
    async state(slot) {
      const read = await ask<PhoneKeyState>("phoneKey", slot)
      if (!read) throw new WalletError("invariant", "the app read no phone key state")
      return read
    },
    make: (slot) => ask<MadePhoneKey>("makePhoneKey", slot),
    async sign(slot, hash) {
      const answer = await ask<PasskeySignature | { unavailable: true }>(
        "signPhoneKey",
        JSON.stringify({ slot, hash: Buffer.from(hash).toString("hex") }),
      )
      if (answer && "unavailable" in answer) throw phoneKeyUnavailable()
      return answer
    },
  }
}

/** The key the page encrypts its stores with, which the app keeps on the phone. */
export interface StoreKey {
  /** The key's 32 bytes. The app makes it on the first read. */
  read(): Promise<Uint8Array>
  /** Deletes the key, so nothing can read what the stores held under it. */
  forget(): Promise<void>
}

/** The app's store key (internal-docs/mobile/README.md, "Where keys rest"). A plain browser has none. */
export function nativeStoreKey(scope: WebKitScope): StoreKey | undefined {
  const handler = scope.webkit?.messageHandlers?.zkmEngine
  if (!handler) return undefined
  return {
    async read() {
      // The app replies with the key as hex text, as it takes the page's bytes.
      const reply = await handler.postMessage({ kind: "storeKey" })
      if (typeof reply !== "string" || !/^[0-9a-f]{64}$/i.test(reply))
        throw new WalletError("invariant", "the app's store key is not 32 bytes of hex")
      return Uint8Array.from(reply.match(/../g)!, (byte) => parseInt(byte, 16))
    },
    async forget() {
      await handler.postMessage({ kind: "forgetStoreKey" })
    },
  }
}

/** Where the app keeps the signed-in account's key, so a launch opens it without its passkey. */
export interface AccountKeeper {
  /** Keeps `account` in place of any other. Rejects on a phone with no screen lock, which keeps none. */
  keep(account: KeptAccount): Promise<void>
  /** Deletes it, so no launch opens the account without its passkey. */
  forget(): Promise<void>
  /**
   * Holds `account` in the app's memory for the page's next load, which opens it once without
   * Face ID, a fingerprint or its passkey. Nothing is stored, and a closed app holds nothing.
   */
  handOff(account: KeptAccount): Promise<void>
  /** The account the last page handed over, as the app held it, once: the next call gives undefined. */
  handed(): Promise<unknown>
}

/**
 * The app's keeper (internal-docs/mobile/README.md, "Where keys rest"). The app hands a kept key back
 * itself, with the `reopen` request, and a handed one when the next page asks. A plain browser has
 * none.
 */
export function nativeKeeper(scope: WebKitScope): AccountKeeper | undefined {
  const handler = scope.webkit?.messageHandlers?.zkmEngine
  if (!handler) return undefined
  return {
    async keep(account) {
      await handler.postMessage({ kind: "keepAccount", body: JSON.stringify(account) })
    },
    async forget() {
      await handler.postMessage({ kind: "forgetAccount" })
    },
    async handOff(account) {
      await handler.postMessage({ kind: "handOffAccount", body: JSON.stringify(account) })
    },
    async handed() {
      const reply = await handler.postMessage({ kind: "takeHandedAccount" })
      return typeof reply === "string" ? (JSON.parse(reply) as unknown) : undefined
    },
  }
}
