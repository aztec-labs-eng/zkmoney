import { describe, expect, it } from "vitest"

import vectors from "../../../backend/invoice-scanner/test/fixtures/credentialVectors.json"
import {
  INGEST_PREIMAGE,
  PAY_PREIMAGE,
  clientDataHashOf,
  credentialMessage,
  importCredentialKey,
  signCredential,
  toBase64url,
} from "./credential"

const hexBytes = (h: string) => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)))
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")

const jwk: JsonWebKey = {
  kty: "OKP",
  crv: "Ed25519",
  d: toBase64url(hexBytes(vectors.seed)),
  x: vectors.publicKey,
}

const byName = (name: string) => vectors.cases.find((c) => c.name === name)!

describe("the preimages", () => {
  it("are the service's, byte for byte", () => {
    expect(INGEST_PREIMAGE(vectors.tenantId, "msg-1")).toBe(byName("ingest").preimage)
    expect(PAY_PREIMAGE(vectors.tenantId, "msg-1", "quote", "312.40", "USD", "")).toBe(
      byName("quote").preimage,
    )
    expect(PAY_PREIMAGE(vectors.tenantId, "msg-1", "pay", "312.40", "USD", "315524000")).toBe(
      byName("pay").preimage,
    )
  })

  it("hash to the service's clientDataHash", async () => {
    for (const c of vectors.cases) {
      expect(hex(await clientDataHashOf(c.preimage))).toBe(c.clientDataHash)
    }
  })
})

describe("signCredential", () => {
  it("signs the vector message under the vector key to the vector header", async () => {
    const key = await importCredentialKey(jwk)
    expect(key.publicKey).toBe(vectors.publicKey)
    for (const c of vectors.cases) {
      const message = credentialMessage(
        vectors.tenantId,
        vectors.issuedAt,
        vectors.nonce,
        await clientDataHashOf(c.preimage),
      )
      expect(new TextDecoder().decode(message)).toBe(c.message)
      const header = await signCredential({
        key,
        tenantId: vectors.tenantId,
        preimage: c.preimage,
        issuedAt: vectors.issuedAt,
        nonce: vectors.nonce,
      })
      expect(header).toBe(c.header)
    }
  })

  it("mints a fresh nonce and the current time by default", async () => {
    const key = await importCredentialKey(jwk)
    const before = Math.floor(Date.now() / 1000)
    const [tenant, issuedAt, nonce, signature] = (
      await signCredential({ key, tenantId: vectors.tenantId, preimage: "x" })
    ).split(" ")
    expect(tenant).toBe(vectors.tenantId)
    expect(Number(issuedAt)).toBeGreaterThanOrEqual(before)
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(signature).toMatch(/^[A-Za-z0-9_-]{86}$/)
  })
})
