import { describe, expect, it, vi } from "vitest"

import { MskDerivedCryptoProvider } from "../src/platform/crypto/MskDerivedCryptoProvider"
import type { AlphaAuthService } from "@obsidion/sdk"

/**
 * Lightweight stub of the auth-service surface the provider depends on
 * (now widened to `Pick<AlphaAuthService, "getDerivedKey">` so both
 * `MobileAlphaAuthService` and `TestAlphaAuthService` satisfy it). The
 * provider must NOT touch any other surface of the service.
 */
function stubAuthService(key: Uint8Array): Pick<AlphaAuthService, "getDerivedKey"> {
  return {
    getDerivedKey: vi.fn(async (domain: string) => {
      if (domain !== "pending-store") {
        throw new Error(`unexpected domain: ${domain}`)
      }
      return key
    }),
  }
}

function key(seed: number): Uint8Array {
  // Deterministic 32-byte key for tests.
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i++) out[i] = (seed + i) & 0xff
  return out
}

describe("MskDerivedCryptoProvider", () => {
  it("encrypt → decrypt round-trips a UTF-8 plaintext", async () => {
    const provider = new MskDerivedCryptoProvider(stubAuthService(key(7)))
    const ct = await provider.encrypt("hello world")
    expect(ct).toMatch(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/)
    const pt = await provider.decrypt(ct)
    expect(pt).toBe("hello world")
  })

  it("round-trips JSON payloads with non-ASCII characters", async () => {
    const provider = new MskDerivedCryptoProvider(stubAuthService(key(11)))
    const json = JSON.stringify({ recipient: "0xdead", amount: "1.0", note: "héllo" })
    const ct = await provider.encrypt(json)
    expect(await provider.decrypt(ct)).toBe(json)
  })

  it("two encrypts of the same plaintext produce different ciphertexts (random IV)", async () => {
    const provider = new MskDerivedCryptoProvider(stubAuthService(key(13)))
    const a = await provider.encrypt("same")
    const b = await provider.encrypt("same")
    expect(a).not.toBe(b)
    expect(await provider.decrypt(a)).toBe("same")
    expect(await provider.decrypt(b)).toBe("same")
  })

  it("decrypt throws on a malformed envelope", async () => {
    const provider = new MskDerivedCryptoProvider(stubAuthService(key(17)))
    await expect(provider.decrypt("not-an-envelope")).rejects.toThrow(/malformed envelope/)
    await expect(provider.decrypt("aa:bb")).rejects.toThrow(/malformed envelope/)
  })

  it("decrypt throws on a tampered ciphertext (GCM auth-tag mismatch)", async () => {
    const provider = new MskDerivedCryptoProvider(stubAuthService(key(19)))
    const ct = await provider.encrypt("plaintext")
    const [iv, body, tag] = ct.split(":")
    // Flip the lowest bit of the body.
    const lastChar = body![body!.length - 1]
    const flipped =
      body!.slice(0, -1) + ((parseInt(lastChar!, 16) ^ 0x1).toString(16))
    const tampered = `${iv}:${flipped}:${tag}`
    await expect(provider.decrypt(tampered)).rejects.toThrow()
  })

  it("decrypt throws on a wrong key (rotation simulation)", async () => {
    const a = new MskDerivedCryptoProvider(stubAuthService(key(23)))
    const b = new MskDerivedCryptoProvider(stubAuthService(key(29)))
    const ct = await a.encrypt("secret")
    await expect(b.decrypt(ct)).rejects.toThrow()
  })

  it("encrypt rejects a non-32-byte key from the auth service", async () => {
    const provider = new MskDerivedCryptoProvider(stubAuthService(new Uint8Array(16)))
    await expect(provider.encrypt("anything")).rejects.toThrow(/expected 32-byte key/)
  })

  it("calls getDerivedKey('pending-store') — does not request other domains", async () => {
    const auth = stubAuthService(key(31))
    const provider = new MskDerivedCryptoProvider(auth)
    await provider.encrypt("x")
    expect(auth.getDerivedKey).toHaveBeenCalledWith("pending-store")
    expect(auth.getDerivedKey).not.toHaveBeenCalledWith(expect.stringMatching(/^(?!pending-store)/))
  })

  it("onKeyChanged returns a working unsubscribe", () => {
    const provider = new MskDerivedCryptoProvider(stubAuthService(key(37)))
    const listener = vi.fn()
    const unsub = provider.onKeyChanged(listener)
    expect(typeof unsub).toBe("function")
    unsub()
    // No public emit surface yet — just verifying the unsubscribe contract.
  })

  it("keyAvailable currently returns true (proxy for derivation-on-demand)", () => {
    const provider = new MskDerivedCryptoProvider(stubAuthService(key(41)))
    expect(provider.keyAvailable()).toBe(true)
  })
})
