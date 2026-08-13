import { afterEach, describe, expect, it, vi } from "vitest"
import { createLocalCrypto, LOCAL_CIPHERTEXT_PREFIX } from "../src/api/crypto"
import { createTestBackend, mockXOAuth, signInWithMockedX, testCrypto } from "./helpers"

afterEach(() => vi.unstubAllGlobals())

describe("local crypto adapter (AES-256-GCM)", () => {
  it("round-trips and never emits the plaintext", async () => {
    const crypto = createLocalCrypto("some-secret-some-secret-some-secret-12")
    const ciphertext = await crypto.encrypt("hello tokens")
    expect(ciphertext.startsWith(LOCAL_CIPHERTEXT_PREFIX)).toBe(true)
    expect(ciphertext).not.toContain("hello tokens")
    expect(await crypto.decrypt(ciphertext)).toBe("hello tokens")
  })

  it("random IVs make repeat encryptions distinct", async () => {
    const crypto = createLocalCrypto("some-secret-some-secret-some-secret-12")
    expect(await crypto.encrypt("x")).not.toBe(await crypto.encrypt("x"))
  })

  it("rejects ciphertext from another key or scheme", async () => {
    const crypto = createLocalCrypto("some-secret-some-secret-some-secret-12")
    const other = createLocalCrypto("other-secret-other-secret-other-secret")
    const ciphertext = await crypto.encrypt("x")
    await expect(other.decrypt(ciphertext)).rejects.toThrow()
    await expect(crypto.decrypt("kms.v1.abcd")).rejects.toThrow(/not produced by/)
  })
})

describe("OAuth tokens at rest", () => {
  it("stores only ciphertext in the account table, decryptable with the injected adapter", async () => {
    const backend = await createTestBackend()
    mockXOAuth()
    await signInWithMockedX(backend)

    const row = backend.db.database
      .prepare('SELECT access_token, refresh_token FROM "account"')
      .get() as { access_token: string; refresh_token: string }
    // The mocked X token exchange issued these plaintexts (tests/helpers.ts).
    expect(row.access_token).not.toBe("x-access-token")
    expect(row.refresh_token).not.toBe("x-refresh-token")
    expect(row.access_token.startsWith(LOCAL_CIPHERTEXT_PREFIX)).toBe(true)
    expect(row.refresh_token.startsWith(LOCAL_CIPHERTEXT_PREFIX)).toBe(true)
    expect(await testCrypto.decrypt(row.access_token)).toBe("x-access-token")
    expect(await testCrypto.decrypt(row.refresh_token)).toBe("x-refresh-token")
  })

  it("re-encrypts refreshed tokens on a repeat sign-in", async () => {
    const backend = await createTestBackend()
    mockXOAuth()
    await signInWithMockedX(backend)
    vi.unstubAllGlobals()
    mockXOAuth()
    await signInWithMockedX(backend)

    const rows = backend.db.database
      .prepare('SELECT access_token FROM "account"')
      .all() as { access_token: string }[]
    expect(rows).toHaveLength(1)
    expect(await testCrypto.decrypt(rows[0].access_token)).toBe("x-access-token")
  })
})
