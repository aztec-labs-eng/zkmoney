import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { EngineState, PasskeySignature } from "../protocol"

/** A message to the app, and its reply. Text bodies, so the app reads what the engine wrote. */
export type AppChannel = (message: { kind: string; body?: string }) => Promise<unknown>

/** Posts a state to the app, as JSON text. */
export function nativeHost(app: AppChannel): (state: EngineState) => void {
  return (state) => void bestEffort("unknown", app({ kind: "state", body: JSON.stringify(state) }))
}

/**
 * Tells the app that the page's work began, with true, and that the last of it ended, so the app
 * holds background time in between (docs/mobile/README.md, "Leaving the app").
 */
export function nativeHold(app: AppChannel): (held: boolean) => void {
  return (held) => void bestEffort("unknown", app({ kind: "work", body: held ? "start" : "end" }))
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
