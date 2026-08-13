import { DatabaseSync } from "node:sqlite"
import { toWebHandler } from "h3"
import { vi } from "vitest"
import { createApiApp } from "../server/app"
import { createAuth, type CampaignContext } from "../server/auth"
import type { Db } from "../server/db"
import { handleSignUp } from "../server/invites"
import { migrate } from "../server/migrate"
import type { OgImageService } from "../server/og-image"

export const TEST_SECRET = "test-secret-test-secret-test-secret-1234"

export interface TestBackend {
  handler: (req: Request) => Promise<Response>
  db: { kind: "sqlite"; database: DatabaseSync }
  baseURL: string
}

/** In-memory SQLite backend, fully isolated per call; sign-up hooks wired like production. */
export async function createTestBackend(
  baseURL = "http://localhost:3000",
  options: { og?: OgImageService | null; campaign?: Partial<CampaignContext> } = {},
): Promise<TestBackend> {
  const db: Db = { kind: "sqlite", database: new DatabaseSync(":memory:") }
  await migrate(db)
  const og = options.og ?? null
  const auth = createAuth({
    db,
    baseURL,
    secret: TEST_SECRET,
    x: { clientId: "test-x-client-id", clientSecret: "test-x-client-secret" },
    onUserCreated: (user, headers) => handleSignUp(db, og, user, headers),
  })
  const campaign: Partial<CampaignContext> = {
    siteUrl: baseURL,
    inviteBaseUrl: `${baseURL}/invite`,
    og,
    ...options.campaign,
  }
  return {
    handler: toWebHandler(createApiApp(auth, db, campaign)),
    db: db as TestBackend["db"],
    baseURL,
  }
}

export const X_USER = {
  id: "1467726470533754880",
  name: "Goose Tavo",
  username: "goosetavo",
  image: "https://pbs.twimg.example/goose.png",
  verifiedType: "blue",
  createdAt: "2020-01-02T03:04:05.000Z",
  followers: 1234,
}

/**
 * Stubs global fetch with X's OAuth endpoints (token exchange + userinfo).
 * Everything the backend calls out to during the callback leg lands here;
 * any other URL fails the test. Restore with vi.unstubAllGlobals().
 *
 * Mirrors the granted scopes (users.read tweet.read offline.access): a
 * refresh token is issued and userinfo answers the full user.fields snapshot
 * the custom getUserInfo requests.
 */
export function mockXOAuth({
  tokenStatus = 200,
  user = {},
}: { tokenStatus?: number; user?: Partial<typeof X_USER> } = {}) {
  const xUser = { ...X_USER, ...user }
  const calls: string[] = []
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    calls.push(url)
    if (url.startsWith("https://api.x.com/2/oauth2/token")) {
      if (tokenStatus !== 200) {
        return Response.json({ error: "invalid_request" }, { status: tokenStatus })
      }
      return Response.json({
        token_type: "bearer",
        access_token: "x-access-token",
        refresh_token: "x-refresh-token",
        expires_in: 7200,
        scope: "users.read tweet.read offline.access",
      })
    }
    if (url.startsWith("https://api.x.com/2/users/me")) {
      return Response.json({
        data: {
          id: xUser.id,
          name: xUser.name,
          username: xUser.username,
          profile_image_url: xUser.image,
          verified: true,
          verified_type: X_USER.verifiedType,
          is_identity_verified: false,
          parody: false,
          subscription_type: "Premium",
          protected: false,
          created_at: X_USER.createdAt,
          description: "goose things",
          location: "The Pond",
          url: "https://zk.money",
          profile_banner_url: "https://pbs.twimg.example/goose-banner.png",
          public_metrics: {
            followers_count: X_USER.followers,
            following_count: 56,
            tweet_count: 789,
            listed_count: 3,
          },
          verified_followers_count: 42,
        },
      })
    }
    throw new Error(`unexpected external fetch in test: ${url}`)
  })
  return { calls }
}

/** Minimal cookie jar: accumulates Set-Cookie values into a Cookie header. */
export class CookieJar {
  private cookies = new Map<string, string>()

  store(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";")
      const eq = pair.indexOf("=")
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      if (value === "" || /max-age=0/i.test(line)) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }

  header(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ")
  }

  has(name: string): boolean {
    return this.cookies.has(name)
  }
}

/** Runs the mocked sign-in round trip and returns the session cookie jar. `extraCookies` rides
 * along on the callback request, the way a browser would send the invite cookie. */
export async function signInWithMockedX(
  backend: TestBackend,
  { extraCookies }: { extraCookies?: string } = {},
): Promise<CookieJar> {
  const jar = new CookieJar()
  const signIn = await backend.handler(
    new Request(`${backend.baseURL}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "twitter", callbackURL: "/" }),
    }),
  )
  if (signIn.status !== 200) throw new Error(`sign-in failed: ${signIn.status}`)
  jar.store(signIn)
  const { url } = (await signIn.json()) as { url: string }
  const state = new URL(url).searchParams.get("state")
  const cookie = [jar.header(), extraCookies].filter(Boolean).join("; ")
  const callback = await backend.handler(
    new Request(
      `${backend.baseURL}/api/auth/callback/twitter?state=${state}&code=mock-oauth-code`,
      { headers: { cookie } },
    ),
  )
  jar.store(callback)
  if (callback.status !== 302) throw new Error(`callback failed: ${callback.status}`)
  return jar
}
