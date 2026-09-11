import { createHash, generateKeyPairSync, randomBytes } from "node:crypto"
import express, { type Express, type Request } from "express"
import { afterAll, beforeEach, describe, expect, it } from "vitest"

import {
  CREDENTIAL_HEADER,
  CREDENTIAL_WINDOW_SECONDS,
  TenantKeyVerifier,
  privateKeyFromSeed,
  publicKeyToBase64url,
  signCredential,
} from "../src/auth/TenantKeyVerifier.js"
import { createCredentialRouter } from "../src/routes/credentialRouter.js"
import { CredentialNotRegistered } from "../src/routes/gate.js"
import { DIGEST_PREIMAGE, SCAN_PREIMAGE, createInvoiceRouter } from "../src/routes/invoiceRouter.js"
import { PgInvoiceStore } from "../src/store/PgInvoiceStore.js"
import vectors from "./fixtures/credentialVectors.json" with { type: "json" }
import { MAILBOX, TENANT, testPool, truncateAll, withServer } from "./fixtures.js"
import { testConfig } from "./harness/config.js"

const pool = testPool()
const store = new PgInvoiceStore(pool)

const seed = Buffer.from(vectors.seed, "hex")
const privateKey = privateKeyFromSeed(seed)
const nonce = () => randomBytes(16).toString("base64url")
const nowSec = () => Math.floor(Date.now() / 1000)

function mint(preimage: string, over: Partial<{ tenantId: string; issuedAt: number; nonce: string; key: typeof privateKey }> = {}) {
  return signCredential({
    privateKey: over.key ?? privateKey,
    tenantId: over.tenantId ?? TENANT,
    preimage,
    issuedAt: over.issuedAt ?? nowSec(),
    nonce: over.nonce ?? nonce(),
  })
}

function fakeReq(header: string | undefined): Request {
  return { header: (name: string) => (name === CREDENTIAL_HEADER ? header : undefined) } as Request
}

const hashOf = (preimage: string) => createHash("sha256").update(preimage).digest()

beforeEach(async () => {
  await truncateAll(pool)
  await store.upsertTenant({ id: TENANT, mailbox: MAILBOX })
})

afterAll(async () => {
  await pool.end()
})

describe("the vectors", () => {
  it("are what this side signs, and what the extension must mirror", () => {
    expect(publicKeyToBase64url(privateKey)).toBe(vectors.publicKey)
    for (const c of vectors.cases) {
      expect(hashOf(c.preimage).toString("hex")).toBe(c.clientDataHash)
      const header = signCredential({
        privateKey,
        tenantId: vectors.tenantId,
        preimage: c.preimage,
        issuedAt: vectors.issuedAt,
        nonce: vectors.nonce,
      })
      expect(header).toBe(c.header)
    }
  })

  it("verify against the registered vector key with the clock pinned", async () => {
    await store.upsertTenant({ id: vectors.tenantId, mailbox: "ap@vector.example" })
    await store.registerCredential(vectors.tenantId, vectors.publicKey)
    const verifier = new TenantKeyVerifier(store, () => vectors.issuedAt * 1000)
    const c = vectors.cases[0]!
    await expect(verifier.verifyAndConsume(fakeReq(c.header), hashOf(c.preimage))).resolves.toEqual({
      subject: vectors.tenantId,
    })
  })
})

describe("the store", () => {
  it("reads back what was registered, and null before", async () => {
    expect(await store.credentialPublicKey(TENANT)).toBeNull()
    const registered = await store.registerCredential(TENANT, vectors.publicKey)
    expect(registered?.publicKey).toBe(vectors.publicKey)
    expect(registered?.registeredAt).toBeInstanceOf(Date)
    expect(await store.credentialPublicKey(TENANT)).toBe(vectors.publicKey)
  })

  it("registers nothing for an unknown tenant", async () => {
    expect(await store.registerCredential("nobody", vectors.publicKey)).toBeNull()
  })

  it("spends a nonce once", async () => {
    const expires = new Date(Date.now() + 60_000)
    expect(await store.consumeCredentialNonce(TENANT, "n1", expires)).toBe(true)
    expect(await store.consumeCredentialNonce(TENANT, "n1", expires)).toBe(false)
    expect(await store.consumeCredentialNonce(TENANT, "n2", expires)).toBe(true)
  })

  it("prunes expired nonces on the next spend", async () => {
    await store.consumeCredentialNonce(TENANT, "old", new Date(Date.now() - 1000))
    await store.consumeCredentialNonce(TENANT, "new", new Date(Date.now() + 60_000))
    const rows = await pool.query(`SELECT nonce FROM tenant_credential_nonces WHERE tenant_id = $1`, [TENANT])
    expect(rows.rows.map((r) => r.nonce)).toEqual(["new"])
  })
})

describe("TenantKeyVerifier", () => {
  const verifier = new TenantKeyVerifier(store)
  const preimage = DIGEST_PREIMAGE(TENANT)

  beforeEach(async () => {
    await store.registerCredential(TENANT, publicKeyToBase64url(privateKey))
  })

  it("claims only a request carrying the header", () => {
    expect(verifier.claims(fakeReq(undefined))).toBe(false)
    expect(verifier.claims(fakeReq(mint(preimage)))).toBe(true)
  })

  it("accepts a good signature and names the tenant", async () => {
    await expect(verifier.verifyAndConsume(fakeReq(mint(preimage)), hashOf(preimage))).resolves.toEqual({
      subject: TENANT,
    })
  })

  it("refuses a signature under a key that is not the registered one", async () => {
    const other = generateKeyPairSync("ed25519").privateKey
    await expect(
      verifier.verifyAndConsume(fakeReq(mint(preimage, { key: other })), hashOf(preimage)),
    ).rejects.toThrow(/does not verify/)
  })

  it("refuses a credential minted for another endpoint", async () => {
    await expect(
      verifier.verifyAndConsume(fakeReq(mint(SCAN_PREIMAGE(TENANT))), hashOf(preimage)),
    ).rejects.toThrow(/does not verify/)
  })

  it("refuses a replay", async () => {
    const header = mint(preimage)
    await verifier.verifyAndConsume(fakeReq(header), hashOf(preimage))
    await expect(verifier.verifyAndConsume(fakeReq(header), hashOf(preimage))).rejects.toThrow(/replayed/)
  })

  it("does not burn the nonce of a credential that failed to verify", async () => {
    const n = nonce()
    const other = generateKeyPairSync("ed25519").privateKey
    await expect(
      verifier.verifyAndConsume(fakeReq(mint(preimage, { key: other, nonce: n })), hashOf(preimage)),
    ).rejects.toThrow()
    await expect(
      verifier.verifyAndConsume(fakeReq(mint(preimage, { nonce: n })), hashOf(preimage)),
    ).resolves.toEqual({ subject: TENANT })
  })

  it("refuses a credential outside its time window", async () => {
    const stale = mint(preimage, { issuedAt: nowSec() - CREDENTIAL_WINDOW_SECONDS - 5 })
    await expect(verifier.verifyAndConsume(fakeReq(stale), hashOf(preimage))).rejects.toThrow(/window/)
    const early = mint(preimage, { issuedAt: nowSec() + CREDENTIAL_WINDOW_SECONDS + 5 })
    await expect(verifier.verifyAndConsume(fakeReq(early), hashOf(preimage))).rejects.toThrow(/window/)
  })

  it("refuses a malformed header", async () => {
    await expect(verifier.verifyAndConsume(fakeReq(`${TENANT} abc`), hashOf(preimage))).rejects.toThrow(
      /malformed/,
    )
  })

  it("names a tenant with no key on file, distinctly from a bad signature", async () => {
    await store.upsertTenant({ id: "other", mailbox: "ap@other.example" })
    await expect(
      verifier.verifyAndConsume(fakeReq(mint(DIGEST_PREIMAGE("other"), { tenantId: "other" })), hashOf(DIGEST_PREIMAGE("other"))),
    ).rejects.toBeInstanceOf(CredentialNotRegistered)
  })
})

describe("through the gate", () => {
  function app(testMode = false): Express {
    const a = express()
    a.use(express.json())
    a.use(
      "/tenants",
      createInvoiceRouter({
        store,
        query: "subject:invoice",
        gate: { testMode, verifiers: [new TenantKeyVerifier(store)], tenants: store },
      }),
    )
    return a
  }

  it("answers 503 for a tenant with no registered key", async () => {
    await withServer(app(), async (base) => {
      const res = await fetch(`${base}/tenants/${TENANT}/digest`, {
        headers: { [CREDENTIAL_HEADER]: mint(DIGEST_PREIMAGE(TENANT)) },
      })
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ error: "no credential registered for tenant" })
    })
  })

  it("serves the digest to a signed request, once", async () => {
    await store.registerCredential(TENANT, publicKeyToBase64url(privateKey))
    await withServer(app(), async (base) => {
      const header = mint(DIGEST_PREIMAGE(TENANT))
      const first = await fetch(`${base}/tenants/${TENANT}/digest`, { headers: { [CREDENTIAL_HEADER]: header } })
      expect(first.status).toBe(200)
      expect((await first.json()).tenant).toBe(TENANT)
      const again = await fetch(`${base}/tenants/${TENANT}/digest`, { headers: { [CREDENTIAL_HEADER]: header } })
      expect(again.status).toBe(401)
    })
  })

  it("refuses a signed credential spent on another endpoint", async () => {
    await store.registerCredential(TENANT, publicKeyToBase64url(privateKey))
    await withServer(app(), async (base) => {
      const res = await fetch(`${base}/tenants/${TENANT}/digest`, {
        headers: { [CREDENTIAL_HEADER]: mint(SCAN_PREIMAGE(TENANT)) },
      })
      expect(res.status).toBe(401)
    })
  })
})

describe("PUT /tenants/:tenantId/credential", () => {
  function app(testMode = false): Express {
    const a = express()
    a.use(express.json())
    a.use("/tenants", createCredentialRouter({ config: testConfig({ IS_TEST_MODE: testMode }), store }))
    return a
  }
  const put = (base: string, tenant: string, body: unknown, token?: string) =>
    fetch(`${base}/tenants/${tenant}/credential`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    })

  it("is behind the admin token", async () => {
    await withServer(app(), async (base) => {
      expect((await put(base, TENANT, { publicKey: vectors.publicKey })).status).toBe(401)
      expect((await put(base, TENANT, { publicKey: vectors.publicKey }, "wrong")).status).toBe(401)
      expect(await store.credentialPublicKey(TENANT)).toBeNull()
    })
  })

  it("registers a key the verifier then accepts", async () => {
    await withServer(app(), async (base) => {
      const res = await put(base, TENANT, { publicKey: vectors.publicKey }, "admin-token")
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.tenant).toBe(TENANT)
      expect(body.publicKey).toBe(vectors.publicKey)
      expect(typeof body.registeredAt).toBe("string")
    })
    const verifier = new TenantKeyVerifier(store)
    const preimage = DIGEST_PREIMAGE(TENANT)
    await expect(verifier.verifyAndConsume(fakeReq(mint(preimage)), hashOf(preimage))).resolves.toEqual({
      subject: TENANT,
    })
  })

  it("refuses a key that is not 32 bytes base64url", async () => {
    await withServer(app(), async (base) => {
      expect((await put(base, TENANT, { publicKey: "not-a-key" }, "admin-token")).status).toBe(400)
      expect((await put(base, TENANT, { publicKey: vectors.publicKey + "=" }, "admin-token")).status).toBe(400)
      expect((await put(base, TENANT, {}, "admin-token")).status).toBe(400)
    })
  })

  it("answers 404 for an unknown tenant", async () => {
    await withServer(app(), async (base) => {
      expect((await put(base, "nobody", { publicKey: vectors.publicKey }, "admin-token")).status).toBe(404)
    })
  })
})
