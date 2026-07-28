import type { CryptoProvider, KnownDerivedKeyDomain } from "@obsidion/front-core"
import type { AlphaAuthService } from "@obsidion/sdk"

const IV_BYTES = 12
const TAG_BYTES = 16

// Same derive-domain as mobile's MskDerivedCryptoProvider so both platforms
// read/write interchangeable envelopes for the same MSK.
const PENDING_STORE_DOMAIN: KnownDerivedKeyDomain = "pending-store"

function bytesToHex(bytes: Uint8Array): string {
  let out = ""
  for (const b of bytes) out += b.toString(16).padStart(2, "0")
  return out
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error("WebCryptoProvider: odd-length hex")
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    if (Number.isNaN(byte)) throw new Error("WebCryptoProvider: malformed hex")
    out[i] = byte
  }
  return out
}

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle
  if (!s) throw new Error("WebCryptoProvider: crypto.subtle is unavailable (insecure context?)")
  return s
}

/**
 * `CryptoProvider` over WebCrypto AES-256-GCM, keyed by
 * `AlphaAuthService.getDerivedKey("pending-store")` (MSK-derived; the MSK
 * itself never crosses through this module).
 *
 * Wire format: `<iv-hex>:<ciphertext-hex>:<auth-tag-hex>` — byte-compatible
 * with mobile's `MskDerivedCryptoProvider`, so encrypted records are portable
 * across platforms for the same MSK. WebCrypto returns `ciphertext ‖ tag`;
 * the tag is split off to preserve that envelope.
 */
export class WebCryptoProvider implements CryptoProvider {
  private readonly authService: Pick<AlphaAuthService, "getDerivedKey">
  private readonly listeners = new Set<() => void>()

  constructor(authService: Pick<AlphaAuthService, "getDerivedKey">) {
    this.authService = authService
  }

  keyAvailable(): boolean {
    // Same contract as mobile: `getDerivedKey` awaits an unlock when needed,
    // so encryption is always allowed to attempt derivation.
    return true
  }

  onKeyChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private async importKey(usage: KeyUsage): Promise<CryptoKey> {
    const key = await this.authService.getDerivedKey(PENDING_STORE_DOMAIN)
    if (key.length !== 32) {
      throw new Error(`WebCryptoProvider: expected 32-byte key, got ${key.length}`)
    }
    return subtle().importKey("raw", key as BufferSource, { name: "AES-GCM" }, false, [usage])
  }

  async encrypt(plaintext: string): Promise<string> {
    const cryptoKey = await this.importKey("encrypt")
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES))
    const sealed = new Uint8Array(
      await subtle().encrypt({ name: "AES-GCM", iv }, cryptoKey, new TextEncoder().encode(plaintext)),
    )
    const ct = sealed.slice(0, sealed.length - TAG_BYTES)
    const tag = sealed.slice(sealed.length - TAG_BYTES)
    return `${bytesToHex(iv)}:${bytesToHex(ct)}:${bytesToHex(tag)}`
  }

  async decrypt(ciphertext: string): Promise<string> {
    const parts = ciphertext.split(":")
    if (parts.length !== 3) throw new Error("WebCryptoProvider.decrypt: malformed envelope")
    const [iv, ct, tag] = parts.map(hexToBytes) as [Uint8Array, Uint8Array, Uint8Array]
    if (iv.length !== IV_BYTES) throw new Error(`WebCryptoProvider.decrypt: bad iv length ${iv.length}`)
    if (tag.length !== TAG_BYTES) {
      throw new Error(`WebCryptoProvider.decrypt: bad tag length ${tag.length}`)
    }
    const sealed = new Uint8Array(ct.length + tag.length)
    sealed.set(ct, 0)
    sealed.set(tag, ct.length)
    const cryptoKey = await this.importKey("decrypt")
    const plaintext = await subtle().decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      cryptoKey,
      sealed as BufferSource,
    )
    return new TextDecoder().decode(plaintext)
  }
}
