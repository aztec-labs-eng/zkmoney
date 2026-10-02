import { createHash } from "node:crypto"
import { createServer, type Server } from "node:http"
import { DatabaseSync } from "node:sqlite"
import { namehash, type Hex } from "viem"
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts"
import { CAMPAIGN_SIWE_CHAIN_ID, buildSiweMessage } from "../src/registration/siweMessage"
import { createApiApp } from "../src/api/app"
import { createAuth, type CampaignContext } from "../src/api/auth"
import { createLocalCrypto } from "../src/api/crypto"
import type { Db } from "../src/api/db"
import { createInlineBackgroundTasks, handleSignUp } from "../src/api/invites"
import { migrate } from "../src/api/migrate"
import type { OgImageService } from "../src/api/og-image"
import { recordReservation } from "../src/api/reservations"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  DOMAIN_RESERVATION_PREIMAGE,
  DOMAIN_SIGN_PREIMAGE,
} from "../src/registration/accountServiceClient"

/** The wire domain createApiApp hashes handles against when no campaign context overrides it. */
export const TEST_ENS_DOMAIN = "oxidestaging.eth"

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
 * Records a reservation for `address` the way the reserve proxy does on a claim server 200, without
 * the claim server: binds the handle and credits a pending referral.
 */
export function bindReservation(
  backend: TestBackend,
  address: string,
  handle: string,
): ReturnType<typeof recordReservation> {
  return recordReservation(backend.db, {
    keyId: address.toLowerCase(),
    handle,
    holdDeadline: undefined,
  })
}

/**
 * The client's reserve call: the bootstrap key signs the preimage over (nameHash, userAddress),
 * and the body carries the handle the proxy binds. `nameHash` defaults to the one `handle` commits
 * to under TEST_ENS_DOMAIN.
 */
export async function reserveViaProxy(
  backend: TestBackend,
  signer: ReturnType<typeof testSigner>,
  handle: string,
  nameHash: Hex = namehash(`${handle}.${TEST_ENS_DOMAIN}`),
): Promise<Response> {
  const userAddress = signer.address
  const digest = createHash("sha256").update(DOMAIN_SIGN_PREIMAGE(nameHash, userAddress)).digest()
  const signature = await signer.sign({ hash: `0x${digest.toString("hex")}` })
  return backend.handler(
    new Request(`${backend.baseURL}/api/registration/reserve`, {
      method: "POST",
      headers: { "content-type": "application/json", [BOOTSTRAP_SIGNATURE_HEADER]: signature },
      body: JSON.stringify({ keyId: signer.address.toLowerCase(), nameHash, userAddress, handle }),
    }),
  )
}

/**
 * The client's recovery call: the bootstrap key signs the timestamped lookup preimage, and the body
 * names the handle the campaign should bind from the claim server's ledger.
 */
export async function recoverViaProxy(
  backend: TestBackend,
  signer: ReturnType<typeof testSigner>,
  handle: string,
  timestamp = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const keyId = signer.address.toLowerCase()
  const digest = createHash("sha256").update(DOMAIN_RESERVATION_PREIMAGE(keyId, timestamp)).digest()
  const signature = await signer.sign({ hash: `0x${digest.toString("hex")}` })
  return backend.handler(
    new Request(`${backend.baseURL}/api/registration/reservation`, {
      method: "POST",
      headers: { "content-type": "application/json", [BOOTSTRAP_SIGNATURE_HEADER]: signature },
      body: JSON.stringify({ keyId, timestamp, handle }),
    }),
  )
}

export interface ClaimServerRequest {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  body: unknown
}

export interface ClaimServerReply {
  status: number
  body: unknown
  headers?: Record<string, string>
}

/** A claim server stand-in on an ephemeral port (the proxy dials node:http, so a fetch stub would
 * never see it); `respond` answers per request, leaves it open forever with "hang", or sends a 200
 * whose body is cut off with "truncate", and every request is kept in `seen`. */
export async function fakeClaimServer(
  respond: (req: ClaimServerRequest) => ClaimServerReply | "hang" | "truncate",
): Promise<{ url: string; server: Server; seen: ClaimServerRequest[] }> {
  const seen: ClaimServerRequest[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (c) => chunks.push(c as Buffer))
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8")
      const request: ClaimServerRequest = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: text ? JSON.parse(text) : null,
      }
      seen.push(request)
      const reply = respond(request)
      if (reply === "hang") return
      if (reply === "truncate") {
        res.writeHead(200, { "content-type": "application/json", "content-length": "99" })
        res.write("{")
        setTimeout(() => res.destroy(), 20)
        return
      }
      res.writeHead(reply.status, { "content-type": "application/json", ...reply.headers })
      res.end(JSON.stringify(reply.body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as { port: number }
  return { url: `http://127.0.0.1:${port}`, server, seen }
}

/**
 * Restates the bound handle the way the reserve flow does after a claim server 200: the write names
 * the key it was reserved under, which is the session's own walletAddress.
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
  {
    extraCookies,
    extraHeaders,
  }: { extraCookies?: string; extraHeaders?: Record<string, string> } = {},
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
      headers: { "content-type": "application/json", cookie, ...extraHeaders },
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
