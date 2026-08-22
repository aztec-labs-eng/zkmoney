import { afterEach, describe, expect, it } from "vitest"
import { vi } from "vitest"
import {
  CookieJar,
  createTestBackend,
  mockXOAuth,
  signInWithMockedX,
  X_USER,
} from "./helpers"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("sign in with X (mocked OAuth)", () => {
  it("redirects to the X authorization endpoint", async () => {
    const backend = await createTestBackend()
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "twitter", callbackURL: "/" }),
      }),
    )
    expect(res.status).toBe(200)
    const { url, redirect } = (await res.json()) as { url: string; redirect: boolean }
    expect(redirect).toBe(true)
    const authorize = new URL(url)
    expect(authorize.origin).toBe("https://x.com")
    expect(authorize.pathname).toBe("/i/oauth2/authorize")
    expect(authorize.searchParams.get("client_id")).toBe("test-x-client-id")
    expect(authorize.searchParams.get("scope")).toBe("users.read tweet.read offline.access")
    expect(authorize.searchParams.get("state")).toBeTruthy()
    expect(authorize.searchParams.get("code_challenge")).toBeTruthy()
    expect(authorize.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/api/auth/callback/twitter",
    )
  })

  it("completes the callback, creates DB-backed user/session/account rows, and sets an HTTP-only cookie", async () => {
    const backend = await createTestBackend()
    const { calls } = mockXOAuth()

    const jar = new CookieJar()
    const signIn = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "twitter", callbackURL: "/" }),
      }),
    )
    jar.store(signIn)
    const { url } = (await signIn.json()) as { url: string }
    const state = new URL(url).searchParams.get("state")

    const callback = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/callback/twitter?state=${state}&code=mock-code`, {
        headers: { cookie: jar.header() },
      }),
    )
    expect(callback.status).toBe(302)
    expect(callback.headers.get("location")).toBe("/")

    const sessionCookie = callback.headers
      .getSetCookie()
      .find((c) => c.startsWith("better-auth.session_token="))
    expect(sessionCookie).toBeDefined()
    expect(sessionCookie).toMatch(/HttpOnly/i)
    expect(sessionCookie).toMatch(/SameSite=Lax/i)
    jar.store(callback)

    // X endpoints actually exercised: token exchange + the userinfo read.
    expect(calls.some((u) => u.startsWith("https://api.x.com/2/oauth2/token"))).toBe(true)
    expect(calls.some((u) => u.startsWith("https://api.x.com/2/users/me"))).toBe(true)

    // Opaque DB-backed session: rows exist and the cookie token matches one.
    const d = backend.db.database
    const users = d.prepare('SELECT * FROM "user"').all() as Record<string, unknown>[]
    expect(users).toHaveLength(1)
    // better-auth's required unique identifier is synthetic (X never
    // discloses the email under our scopes); the email column is the
    // user-entered contact email, NULL until the notifications modal sets it.
    expect(users[0].sign_in_identifier).toBe(`${X_USER.id}@x.invalid`)
    expect(users[0].email).toBeNull()
    expect(users[0].email_verified).toBe(0)
    expect(users[0].name).toBe(X_USER.name)
    expect(users[0].handle).toBe(X_USER.username)
    // X profile snapshot columns, captured at creation.
    expect(users[0].x_verified).toBe(1)
    expect(users[0].x_verified_type).toBe(X_USER.verifiedType)
    expect(users[0].x_identity_verified).toBe(0)
    expect(users[0].x_subscription_type).toBe("Premium")
    expect(users[0].x_created_at).toBe(X_USER.createdAt)
    expect(users[0].x_followers_count).toBe(X_USER.followers)
    expect(users[0].x_post_count).toBe(789)
    expect(users[0].x_verified_followers_count).toBe(42)
    const accounts = d.prepare('SELECT * FROM "account"').all() as Record<string, unknown>[]
    expect(accounts).toHaveLength(1)
    expect(accounts[0].provider_id).toBe("twitter")
    expect(accounts[0].account_id).toBe(X_USER.id)
    // offline.access: the refresh token is stored for later share verification.
    expect(accounts[0].refresh_token).toBeTruthy()
    const sessions = d.prepare('SELECT * FROM "session"').all() as Record<string, unknown>[]
    expect(sessions).toHaveLength(1)

    const session = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/get-session`, {
        headers: { cookie: jar.header() },
      }),
    )
    expect(session.status).toBe(200)
    const sessionBody = (await session.json()) as {
      user: { name: string; handle?: string }
    } | null
    expect(sessionBody?.user.name).toBe(X_USER.name)
    expect(sessionBody?.user.handle).toBe(X_USER.username)
  })

  it("uses Secure __Secure- cookies on an https baseURL", async () => {
    const backend = await createTestBackend("https://campaign.zk.money")
    mockXOAuth()
    const jar = new CookieJar()
    const signIn = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "twitter", callbackURL: "/" }),
      }),
    )
    jar.store(signIn)
    const { url } = (await signIn.json()) as { url: string }
    const state = new URL(url).searchParams.get("state")
    const callback = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/callback/twitter?state=${state}&code=mock-code`, {
        headers: { cookie: jar.header() },
      }),
    )
    expect(callback.status).toBe(302)
    const sessionCookie = callback.headers
      .getSetCookie()
      .find((c) => c.includes("session_token="))
    expect(sessionCookie).toBeDefined()
    expect(sessionCookie).toMatch(/^__Secure-/)
    expect(sessionCookie).toMatch(/Secure/i)
    expect(sessionCookie).toMatch(/HttpOnly/i)
  })

  it("rejects the callback when the X token exchange fails", async () => {
    const backend = await createTestBackend()
    mockXOAuth({ tokenStatus: 400 })
    const jar = new CookieJar()
    const signIn = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "twitter", callbackURL: "/" }),
      }),
    )
    jar.store(signIn)
    const { url } = (await signIn.json()) as { url: string }
    const state = new URL(url).searchParams.get("state")
    const callback = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/callback/twitter?state=${state}&code=bad-code`, {
        headers: { cookie: jar.header() },
      }),
    )
    // better-auth surfaces provider failures as a redirect to its error page.
    expect(callback.status).toBe(302)
    expect(callback.headers.get("location")).toContain("error")
    expect(
      callback.headers.getSetCookie().find((c) => c.includes("session_token=")),
    ).toBeUndefined()
    expect(backend.db.database.prepare('SELECT * FROM "session"').all()).toHaveLength(0)
  })
})

describe("get-session response minimization", () => {
  it("rejects protected endpoints without a session and for a forged token", async () => {
    const backend = await createTestBackend()
    const bare = await backend.handler(new Request(`${backend.baseURL}/api/admission`))
    expect(bare.status).toBe(401)
    const forged = await backend.handler(
      new Request(`${backend.baseURL}/api/admission`, {
        headers: { cookie: "better-auth.session_token=forged-token.forged-signature" },
      }),
    )
    expect(forged.status).toBe(401)
  })

  it("returns exactly the consumed user fields, no session record or X snapshot", async () => {
    const backend = await createTestBackend()
    mockXOAuth()
    const jar = await signInWithMockedX(backend)
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/get-session`, {
        headers: { cookie: jar.header() },
      }),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(Object.keys(body)).toEqual(["user"])
    const user = body.user as Record<string, unknown>
    expect(Object.keys(user).sort()).toEqual([
      "handle",
      "id",
      "image",
      "inviteCountGeneral",
      "inviteCountShareOnX",
      "name",
    ])
    expect(user.name).toBe(X_USER.name)
    expect(user.handle).toBe(X_USER.username)
  })
})

describe("update-user", () => {
  it("cannot rewrite the X handle or profile snapshot", async () => {
    const backend = await createTestBackend()
    mockXOAuth()
    const jar = await signInWithMockedX(backend)
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/update-user`, {
        method: "POST",
        headers: { cookie: jar.header(), "content-type": "application/json" },
        body: JSON.stringify({ name: "New Name", handle: "someone-else", xVerified: true }),
      }),
    )
    expect(res.status).toBe(400)
    const users = backend.db.database.prepare('SELECT * FROM "user"').all() as Record<
      string,
      unknown
    >[]
    expect(users[0].handle).toBe(X_USER.username)
    // Updates that leave the handle alone still work.
    const ok = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/update-user`, {
        method: "POST",
        headers: { cookie: jar.header(), "content-type": "application/json" },
        body: JSON.stringify({ name: "New Name" }),
      }),
    )
    expect(ok.status).toBe(200)
  })
})

describe("contact email", () => {
  it("is settable via update-user and lands in the email column", async () => {
    const backend = await createTestBackend()
    mockXOAuth()
    const jar = await signInWithMockedX(backend)
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/update-user`, {
        method: "POST",
        headers: { cookie: jar.header(), "content-type": "application/json" },
        body: JSON.stringify({ contactEmail: "goose@example.com" }),
      }),
    )
    expect(res.status).toBe(200)
    const users = backend.db.database.prepare('SELECT * FROM "user"').all() as Record<
      string,
      unknown
    >[]
    expect(users[0].email).toBe("goose@example.com")
    expect(users[0].sign_in_identifier).toBe(`${X_USER.id}@x.invalid`)
    // The saved address is server-side only; get-session never returns it.
    const session = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/get-session`, {
        headers: { cookie: jar.header() },
      }),
    )
    const body = (await session.json()) as { user: Record<string, unknown> } | null
    expect(body?.user).not.toHaveProperty("contactEmail")
  })
})

describe("sign out", () => {
  it("revokes the DB session and clears the cookie", async () => {
    const backend = await createTestBackend()
    mockXOAuth()
    const jar = await signInWithMockedX(backend)

    const signOut = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/sign-out`, {
        method: "POST",
        headers: { cookie: jar.header(), "content-type": "application/json" },
        body: "{}",
      }),
    )
    expect(signOut.status).toBe(200)
    expect(backend.db.database.prepare('SELECT * FROM "session"').all()).toHaveLength(0)

    // The old cookie no longer authenticates even if the client kept it.
    const staleCookie = jar.header()
    jar.store(signOut)
    expect(jar.has("better-auth.session_token")).toBe(false)
    const rewards = await backend.handler(
      new Request(`${backend.baseURL}/api/admission`, { headers: { cookie: staleCookie } }),
    )
    expect(rewards.status).toBe(401)
    const session = await backend.handler(
      new Request(`${backend.baseURL}/api/auth/get-session`, {
        headers: { cookie: staleCookie },
      }),
    )
    expect(await session.json()).toBeNull()
  })
})
