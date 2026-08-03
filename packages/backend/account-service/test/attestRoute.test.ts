import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { AddressInfo } from "node:net"
import express, { type Express } from "express"

import { createPool } from "../src/db/pool.js"
import { PgAppAttestStore } from "../src/stores/PgAppAttestStore.js"
import { AppAttestVerifier } from "../src/gating/AppAttestVerifier.js"
import { disabledLimiters } from "./harness/limiters.js"
import {
  ATTEST_KEY_PREIMAGE,
  createAttestRouter,
  type AttestationVerifier,
} from "../src/services/attest/router.js"
import {
  TEST_AAGUID,
  TEST_APP_ID,
  generateAttestation,
  getTestRootCaPem,
} from "./fixtures/generateAttestFixture.js"

const pool = createPool()
const store = new PgAppAttestStore(pool)

beforeEach(async () => {
  await pool.query("TRUNCATE app_attest_keys")
})

afterAll(async () => {
  await pool.end()
})

function buildApp(verifier: AttestationVerifier, isTestMode: boolean): Express {
  const app = express()
  app.use(express.json())
  app.use(
    "/attest",
    createAttestRouter(verifier, store, { IS_TEST_MODE: isTestMode }, disabledLimiters()),
  )
  return app
}

async function withServer(app: Express, fn: (base: string) => Promise<void>): Promise<void> {
  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const port = (server.address() as AddressInfo).port
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

function post(base: string, body: unknown): Promise<Response> {
  return fetch(`${base}/attest/key`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

describe("POST /attest/key", () => {
  it("verifies a real attestation and registers the credential public key", async () => {
    const verifier = new AppAttestVerifier(false, null, {
      rootCaPem: await getTestRootCaPem(),
      appId: TEST_APP_ID,
      aaguid: TEST_AAGUID,
    })
    const { attestation, keyId, publicKey } = await generateAttestation(ATTEST_KEY_PREIMAGE)

    await withServer(buildApp(verifier, false), async (base) => {
      const res = await post(base, { keyId, attestation })
      expect(res.status).toBe(201)
      expect((await res.json()).keyId).toBe(keyId)
      expect((await store.getByKeyId(keyId))?.publicKey).toBe(publicKey)
    })
  })

  it("rejects an invalid attestation with 401 and registers nothing", async () => {
    const verifier = new AppAttestVerifier(false, null, {
      rootCaPem: await getTestRootCaPem(),
      appId: TEST_APP_ID,
      aaguid: TEST_AAGUID,
    })
    await withServer(buildApp(verifier, false), async (base) => {
      const keyId = "bm90LWEtcmVhbC1hdHRlc3RhdGlvbg=="
      const res = await post(base, { keyId, attestation: Buffer.from("garbage").toString("base64") })
      expect(res.status).toBe(401)
      expect(await store.getByKeyId(keyId)).toBeUndefined()
    })
  })

  it("rejects a malformed body with 400", async () => {
    const verifier = new AppAttestVerifier(false, null, {
      rootCaPem: await getTestRootCaPem(),
      appId: TEST_APP_ID,
      aaguid: TEST_AAGUID,
    })
    await withServer(buildApp(verifier, false), async (base) => {
      const res = await post(base, { keyId: "abc" }) // missing attestation
      expect(res.status).toBe(400)
    })
  })

  it("re-registers the same keyId idempotently (pubkey unchanged)", async () => {
    const verifier = new AppAttestVerifier(false, null, {
      rootCaPem: await getTestRootCaPem(),
      appId: TEST_APP_ID,
      aaguid: TEST_AAGUID,
    })
    const { attestation, keyId, publicKey } = await generateAttestation(ATTEST_KEY_PREIMAGE)

    await withServer(buildApp(verifier, false), async (base) => {
      expect((await post(base, { keyId, attestation })).status).toBe(201)
      expect((await post(base, { keyId, attestation })).status).toBe(201)
      expect((await store.getByKeyId(keyId))?.publicKey).toBe(publicKey)
    })
  })

  it("returns a generic 500 with no err.message leak when registration fails after verification", async () => {
    const secret = "postgresql://user:pw@db.internal:5432/acct"
    const verifier: AttestationVerifier = {
      verifyAttestation: async () => ({ publicKey: "04" + "11".repeat(64) }),
    }
    const throwingStore = {
      register: async () => {
        throw new Error(`connection failed: ${secret}`)
      },
    }
    const app = express()
    app.use(express.json())
    app.use(
      "/attest",
      createAttestRouter(verifier, throwingStore, { IS_TEST_MODE: false }, disabledLimiters()),
    )
    await withServer(app, async (base) => {
      const res = await post(base, { keyId: "abc", attestation: "x" })
      expect(res.status).toBe(500)
      const body = await res.text()
      expect(body).not.toContain(secret)
      expect(body).not.toContain("connection failed")
    })
  })

  it("short-circuits under IS_TEST_MODE — 201 with a dummy key, verifier never called", async () => {
    const verifier: AttestationVerifier = {
      verifyAttestation: async () => {
        throw new Error("verifier must not be called in IS_TEST_MODE")
      },
    }
    await withServer(buildApp(verifier, true), async (base) => {
      const keyId = "dGVzdC1tb2RlLWtleQ=="
      const res = await post(base, { keyId, attestation: "ignored" })
      expect(res.status).toBe(201)
      expect((await store.getByKeyId(keyId))?.publicKey).toBe("04" + "00".repeat(64))
    })
  })
})
