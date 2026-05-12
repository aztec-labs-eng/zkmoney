/**
 * MskDerivedCryptoProvider — concrete `CryptoProvider` impl for mobile.
 *
 * Reads `AlphaAuthService.getDerivedKey('pending-store')` to fetch a
 * 32-byte key derived from the unlocked MSK via `poseidon2HashWithSeparator`.
 * The MSK itself NEVER crosses through this module — only the derived key.
 *
 * Encryption: AES-256-GCM via Node's `crypto` API. On React Native this
 * resolves to `react-native-quick-crypto` (see
 * `packages/mobile/wallet-mobile/mocks/crypto-mock.js` and the
 * `metro.config.js` `crypto` alias). On Node-side vitest tests it's the real
 * `node:crypto` module.
 *
 * Layering note: this file lives in `packages/mobile/wallet-mobile/src/platform/`
 * because it's mobile-only (depends on Node's `crypto` shim). The interface
 * (`CryptoProvider`) lives in `front-core` so other consumers can inject
 * their own implementations without taking an RN dependency.
 *
 * Constructor takes `Pick<AlphaAuthService, "getDerivedKey">` rather than
 * a concrete impl so both `MobileAlphaAuthService` and
 * `TestAlphaAuthService` (test mode, simulator-only) satisfy the dependency.
 *
 * Wire format: `<iv-hex>:<ciphertext-hex>:<auth-tag-hex>`. All three pieces
 * are hex-encoded to keep the envelope a printable string suitable for
 * `IStorageAdapter` (which is `string | null`).
 */

import { createCipheriv, createDecipheriv, randomBytes } from "crypto"
import type { CryptoProvider, KnownDerivedKeyDomain } from "@obsidion/front-core"
import type { AlphaAuthService } from "@obsidion/sdk"

const ALGO = "aes-256-gcm"
const IV_BYTES = 12 // GCM standard nonce length
const TAG_BYTES = 16

// Hardcoded derive-domain typed against the front-core union so adding a
// new domain forces a deliberate type-system update at this call site.
const PENDING_STORE_DOMAIN: KnownDerivedKeyDomain = "pending-store"

export class MskDerivedCryptoProvider implements CryptoProvider {
  private readonly authService: Pick<AlphaAuthService, "getDerivedKey">
  private readonly listeners = new Set<() => void>()

  constructor(authService: Pick<AlphaAuthService, "getDerivedKey">) {
    this.authService = authService
  }

  /**
   * Returns true if the auth service currently has the MSK cached. Note
   * that even if this returns false, `encrypt`/`decrypt` will still attempt
   * to derive (which may unlock the key); this is just a non-throwing
   * "do I need to prompt?" probe for callers that want to gate UI.
   */
  keyAvailable(): boolean {
    // No public sync probe on `MobileAlphaAuthService`. Treat the cached
    // state as the proxy: if `getDerivedKey` is called we will await an
    // async unlock if needed. UI gating callers should rely on the higher-
    // level `isAuthed`/`hasMsk` signals that the auth service exposes;
    // here we conservatively return true so `encrypt` is always allowed
    // to attempt derivation.
    return true
  }

  /**
   * Subscribe to key-rotation events. Currently a no-op-ish listener
   * registry — the auth service does not yet emit a public key-changed
   * signal, so callers won't be notified on AppState background. When the
   * auth service grows that surface (in a follow-up unit), wire this
   * listener up to forward those events.
   *
   * Returning a working unsubscribe contract NOW means the consumer code
   * (PendingTxStore) doesn't need to change when the upstream signal lands.
   */
  onKeyChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async encrypt(plaintext: string): Promise<string> {
    const key = await this.authService.getDerivedKey(PENDING_STORE_DOMAIN)
    if (key.length !== 32) {
      throw new Error(
        `MskDerivedCryptoProvider.encrypt: expected 32-byte key, got ${key.length}`,
      )
    }
    const iv = randomBytes(IV_BYTES)
    const cipher = createCipheriv(ALGO, Buffer.from(key), iv)
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
    const tag = cipher.getAuthTag()
    return `${iv.toString("hex")}:${ct.toString("hex")}:${tag.toString("hex")}`
  }

  async decrypt(ciphertext: string): Promise<string> {
    const parts = ciphertext.split(":")
    if (parts.length !== 3) {
      throw new Error("MskDerivedCryptoProvider.decrypt: malformed envelope")
    }
    const [ivHex, ctHex, tagHex] = parts
    const iv = Buffer.from(ivHex!, "hex")
    const ct = Buffer.from(ctHex!, "hex")
    const tag = Buffer.from(tagHex!, "hex")
    if (iv.length !== IV_BYTES) {
      throw new Error(
        `MskDerivedCryptoProvider.decrypt: bad iv length ${iv.length}`,
      )
    }
    if (tag.length !== TAG_BYTES) {
      throw new Error(
        `MskDerivedCryptoProvider.decrypt: bad tag length ${tag.length}`,
      )
    }

    const key = await this.authService.getDerivedKey(PENDING_STORE_DOMAIN)
    if (key.length !== 32) {
      throw new Error(
        `MskDerivedCryptoProvider.decrypt: expected 32-byte key, got ${key.length}`,
      )
    }
    const decipher = createDecipheriv(ALGO, Buffer.from(key), iv)
    decipher.setAuthTag(tag)
    const pt = Buffer.concat([decipher.update(ct), decipher.final()])
    return pt.toString("utf8")
  }
}
