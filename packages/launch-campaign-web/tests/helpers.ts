import { DatabaseSync } from "node:sqlite"
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts"
import { CAMPAIGN_SIWE_CHAIN_ID, buildSiweMessage } from "../src/registration/siweMessage"
import { createApiApp } from "../src/api/app"
import { createAuth, type CampaignContext } from "../src/api/auth"
import { createLocalCrypto } from "../src/api/crypto"
import type { Db } from "../src/api/db"
import { createInlineBackgroundTasks, handleSignUp } from "../src/api/invites"
import { migrate } from "../src/api/migrate"
import type { OgImageService } from "../src/api/og-image"

export const TEST_SECRET = "test-secret-test-secret-test-secret-1234"

export const testCrypto = createLocalCrypto(TEST_SECRET)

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
  const background = createInlineBackgroundTasks(db, og)
  const auth = createAuth({
    db,
    baseURL,
    secret: TEST_SECRET,
    crypto: testCrypto,
    onUserCreated: (user, headers) => handleSignUp(db, og, background, user, headers),
  })
  const campaign: Partial<CampaignContext> = {
    siteUrl: baseURL,
    inviteBaseUrl: `${baseURL}/invite`,
    og,
    background,
    ...options.campaign,
  }
  const app = createApiApp(auth, db, campaign)
  return {
    handler: async (req) => app.fetch(req),
    db: db as TestBackend["db"],
    baseURL,
  }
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

/**
 * Sets the signed-in user's handle the way the reserve flow does: the write names the key it was
 * reserved under, which is the session's own walletAddress.
 */
export function pickName(
  backend: TestBackend,
  cookie: string,
  handle: string,
  bootstrapAddress: string,
): Promise<Response> {
  return backend.handler(
    new Request(`${backend.baseURL}/api/auth/update-user`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ handle, bootstrapAddress }),
    }),
  )
}

/** A locally-generated key standing in for `campaignAccount.ts`'s passkey-derived one. */
export function testSigner(privateKey = generatePrivateKey()) {
  return privateKeyToAccount(privateKey)
}

/**
 * Runs the campaign's siwe sign-in round trip (nonce -> sign -> verify) against a real signer, and
 * returns the session cookie jar — the siwe-flow replacement for the removed `signInWithMockedX`.
 */
export async function signInWithSiwe(
  backend: TestBackend,
  signer = testSigner(),
  { extraCookies }: { extraCookies?: string } = {},
): Promise<CookieJar> {
  const jar = new CookieJar()
  const nonceRes = await backend.handler(
    new Request(`${backend.baseURL}/api/auth/siwe/nonce`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ walletAddress: signer.address, chainId: CAMPAIGN_SIWE_CHAIN_ID }),
    }),
  )
  if (nonceRes.status !== 200) throw new Error(`nonce failed: ${nonceRes.status}`)
  jar.store(nonceRes)
  const { nonce } = (await nonceRes.json()) as { nonce: string }

  const message = buildSiweMessage({
    domain: new URL(backend.baseURL).host,
    address: signer.address,
    uri: backend.baseURL,
    chainId: CAMPAIGN_SIWE_CHAIN_ID,
    nonce,
  })
  const signature = await signer.signMessage({ message })
  const cookie = [jar.header(), extraCookies].filter(Boolean).join("; ")

  const verify = await backend.handler(
    new Request(`${backend.baseURL}/api/auth/siwe/verify`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        message,
        signature,
        walletAddress: signer.address,
        chainId: CAMPAIGN_SIWE_CHAIN_ID,
      }),
    }),
  )
  if (verify.status !== 200) throw new Error(`verify failed: ${verify.status}`)
  jar.store(verify)
  return jar
}
