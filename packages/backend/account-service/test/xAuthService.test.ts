/**
 * X sign-in service: PKCE shape, one-shot state redemption, and the key hygiene that keeps a
 * session credential un-exfiltratable.
 */
import { describe, expect, it, vi } from "vitest"
import { generateKeyPairSync } from "node:crypto"

import { XAuthService } from "../src/services/xauth/x_auth_service.js"
import { subjectForXUser } from "../src/gating/xSessionCredential.js"
import { boundNameDigest, composeWireNameHash } from "../src/services/domain/wireNameHash.js"
import { IdentityHasher } from "../src/stores/identityHash.js"
import { HttpError } from "../src/httpError.js"

const CONFIG = {
  clientId: "test-client",
  redirectUri: "https://wallet.example/auth/x/callback",
  sessionTtlSeconds: 900,
  handshakeTtlSeconds: 600,
  minAccountAgeDays: 0,
}

const BINDING = { hasher: new IdentityHasher("test-pepper"), ensDomain: "oxidestaging.eth" }

const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
const PUBLIC_JWK = publicKey.export({ format: "jwk" }) as { kty: string; crv: string; x: string; y: string }

function fakeStore() {
  const handshakes = new Map<string, string>()
  const sessions: Array<{
    sessionId: string
    subject: string
    boundName: Buffer
    publicKey: JsonWebKey
  }> = []
  return {
    sessions,
    handshakes,
    putHandshake: vi.fn(async (state: string, verifier: string) => {
      handshakes.set(state, verifier)
    }),
    // One-shot, like the SQL: the read deletes.
    takeHandshake: vi.fn(async (state: string) => {
      const v = handshakes.get(state)
      handshakes.delete(state)
      return v
    }),
    createSession: vi.fn(
      async (p: { sessionId: string; subject: string; boundName: Buffer; publicKey: JsonWebKey }) => {
        sessions.push(p)
      },
    ),
  }
}

function fakeApi(id = "9876", handle = "Alice_X", createdAtMs?: number) {
  return {
    exchangeCode: vi.fn(async () => ({ accessToken: "token" })),
    identify: vi.fn(async () => ({ id, handle, createdAtMs })),
  }
}

describe("XAuthService.start", () => {
  it("returns an S256 PKCE authorize URL and stashes the verifier server-side", async () => {
    const store = fakeStore()
    const service = new XAuthService(fakeApi(), store as never, CONFIG, BINDING)

    const { authorizeUrl, state } = await service.start()
    const url = new URL(authorizeUrl)

    expect(url.origin + url.pathname).toBe("https://x.com/i/oauth2/authorize")
    expect(url.searchParams.get("response_type")).toBe("code")
    expect(url.searchParams.get("client_id")).toBe(CONFIG.clientId)
    expect(url.searchParams.get("redirect_uri")).toBe(CONFIG.redirectUri)
    expect(url.searchParams.get("code_challenge_method")).toBe("S256")
    expect(url.searchParams.get("code_challenge")).toBeTruthy()
    expect(url.searchParams.get("state")).toBe(state)

    // The verifier must never travel to the browser — only the challenge does.
    expect(authorizeUrl).not.toContain(store.handshakes.get(state)!)
    expect(store.handshakes.get(state)).toBeTruthy()
  })

  it("mints unguessable, unique state per call", async () => {
    const service = new XAuthService(fakeApi(), fakeStore() as never, CONFIG, BINDING)
    const a = await service.start()
    const b = await service.start()
    expect(a.state).not.toBe(b.state)
    expect(a.state.length).toBeGreaterThanOrEqual(32)
  })
})

describe("XAuthService.createSession", () => {
  it("binds the client key to the X account's derived subject", async () => {
    const store = fakeStore()
    const api = fakeApi("9876")
    const service = new XAuthService(api, store as never, CONFIG, BINDING)
    const { state } = await service.start()

    const session = await service.createSession({ code: "code", state, publicKey: PUBLIC_JWK })

    expect(session.subject).toBe(subjectForXUser("9876"))
    expect(session.expiresInSeconds).toBe(CONFIG.sessionTtlSeconds)
    expect(store.sessions).toHaveLength(1)
    expect(store.sessions[0].publicKey).toEqual(PUBLIC_JWK)
    expect(api.exchangeCode).toHaveBeenCalledWith("code", expect.any(String))
  })

  it("returns the verified handle lowercased, storing only its bound-name digest", async () => {
    const store = fakeStore()
    const service = new XAuthService(fakeApi("9876", "Alice_X"), store as never, CONFIG, BINDING)
    const { state } = await service.start()

    const session = await service.createSession({ code: "code", state, publicKey: PUBLIC_JWK })

    expect(session.handle).toBe("alice_x")
    expect(store.sessions[0].boundName).toEqual(
      boundNameDigest(BINDING.hasher, composeWireNameHash("alice_x", BINDING.ensDomain)),
    )
    // The plaintext handle must never reach the store — that is the property this digest buys.
    expect(store.sessions[0]).not.toHaveProperty("handle")
  })

  it("refuses a replayed state — the handshake is one-shot", async () => {
    const service = new XAuthService(fakeApi(), fakeStore() as never, CONFIG, BINDING)
    const { state } = await service.start()

    await service.createSession({ code: "code", state, publicKey: PUBLIC_JWK })
    await expect(
      service.createSession({ code: "code", state, publicKey: PUBLIC_JWK }),
    ).rejects.toThrow(HttpError)
  })

  it("refuses an unknown state", async () => {
    const service = new XAuthService(fakeApi(), fakeStore() as never, CONFIG, BINDING)
    await expect(
      service.createSession({ code: "code", state: "never-issued", publicKey: PUBLIC_JWK }),
    ).rejects.toThrow(/unknown or expired/)
  })

  it("refuses a key carrying a private component", async () => {
    const service = new XAuthService(fakeApi(), fakeStore() as never, CONFIG, BINDING)
    const { state } = await service.start()
    const withPrivate = { ...PUBLIC_JWK, d: "should-never-be-sent" }
    await expect(
      service.createSession({ code: "code", state, publicKey: withPrivate as never }),
    ).rejects.toThrow(/public key/)
  })

  it("refuses a non-P-256 key", async () => {
    const service = new XAuthService(fakeApi(), fakeStore() as never, CONFIG, BINDING)
    const { state } = await service.start()
    await expect(
      service.createSession({
        code: "code",
        state,
        publicKey: { ...PUBLIC_JWK, crv: "P-384" } as never,
      }),
    ).rejects.toThrow(/P-256/)
  })

  it("surfaces an X rejection as a 401 without leaking the cause", async () => {
    const api = fakeApi()
    api.exchangeCode = vi.fn(async () => {
      throw new Error("X API 400")
    })
    const service = new XAuthService(api, fakeStore() as never, CONFIG, BINDING)
    const { state } = await service.start()

    await expect(
      service.createSession({ code: "bad", state, publicKey: PUBLIC_JWK }),
    ).rejects.toMatchObject({ status: 401, message: "X sign-in failed" })
  })
})

describe("XAuthService.createSession — account-age floor", () => {
  const GATED = { ...CONFIG, minAccountAgeDays: 365 }
  const DAY_MS = 86_400_000

  it("refuses an account younger than the floor and mints no session", async () => {
    const store = fakeStore()
    const api = fakeApi("9876", "Alice_X", Date.now() - 30 * DAY_MS)
    const service = new XAuthService(api, store as never, GATED, BINDING)
    const { state } = await service.start()

    await expect(
      service.createSession({ code: "code", state, publicKey: PUBLIC_JWK }),
    ).rejects.toMatchObject({ status: 403, options: { details: { reason: "x_account_too_young" } } })
    expect(store.sessions).toHaveLength(0)
  })

  it("admits an account past the floor", async () => {
    const store = fakeStore()
    const api = fakeApi("9876", "Alice_X", Date.now() - 400 * DAY_MS)
    const service = new XAuthService(api, store as never, GATED, BINDING)
    const { state } = await service.start()

    const session = await service.createSession({ code: "code", state, publicKey: PUBLIC_JWK })
    expect(session.handle).toBe("alice_x")
    expect(store.sessions).toHaveLength(1)
  })

  it("fails closed when X reports no created_at", async () => {
    const store = fakeStore()
    const service = new XAuthService(fakeApi(), store as never, GATED, BINDING)
    const { state } = await service.start()

    await expect(
      service.createSession({ code: "code", state, publicKey: PUBLIC_JWK }),
    ).rejects.toMatchObject({ status: 403, options: { details: { reason: "x_account_age_unknown" } } })
    expect(store.sessions).toHaveLength(0)
  })

  it("a floor of 0 disables the check, even with no created_at", async () => {
    const store = fakeStore()
    const service = new XAuthService(fakeApi(), store as never, CONFIG, BINDING)
    const { state } = await service.start()

    await service.createSession({ code: "code", state, publicKey: PUBLIC_JWK })
    expect(store.sessions).toHaveLength(1)
  })
})
