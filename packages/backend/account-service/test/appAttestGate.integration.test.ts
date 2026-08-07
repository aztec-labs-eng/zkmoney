import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { AddressInfo } from "node:net"
import { createHash } from "node:crypto"
import express, { type Express } from "express"
import type { Address, Hex } from "viem"

import { createApp } from "../app.js"
import { createPool } from "../src/db/pool.js"
import { PgAppAttestStore } from "../src/stores/PgAppAttestStore.js"
import { AppAttestVerifier } from "../src/gating/AppAttestVerifier.js"
import { requireCredential } from "../src/gating/credential.js"
import { AppAttestCredential } from "../src/gating/appAttestCredential.js"
import { DOMAIN_SIGN_PREIMAGE } from "../src/services/domain/router.js"
import { ATTEST_KEY_PREIMAGE, createAttestRouter } from "../src/services/attest/router.js"
import { disabledLimiters, resetLimiterCounters } from "./harness/limiters.js"
import type { AccountServiceConfig } from "../src/config.js"
import {
  TEST_AAGUID,
  TEST_APP_ID,
  generateAssertion,
  generateAttestation,
  getTestRootCaPem,
} from "./fixtures/generateAttestFixture.js"

const pool = createPool()
const store = new PgAppAttestStore(pool)

const NAME = ("0x" + "11".repeat(32)) as Hex
const ADDR = ("0x" + "22".repeat(20)) as Address
const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

beforeEach(async () => {
  await pool.query("TRUNCATE app_attest_keys")
  // The last case boots a real createApp outside test mode, so its limiters are live and its
  // one gated request lands on whatever count an earlier suite left behind.
  await resetLimiterCounters(pool)
})

afterAll(async () => {
  await pool.end()
})

// A test-CA verifier + the attest route + a gated /domain/sign sharing one store.
function buildGatedApp(verifier: AppAttestVerifier): Express {
  const app = express()
  app.use(express.json())
  app.use(
    "/attest",
    createAttestRouter(verifier, store, { IS_TEST_MODE: false }, disabledLimiters()),
  )
  const gate = requireCredential({
    testMode: false,
    verifiers: [new AppAttestCredential(verifier, store)],
    preimage: (req) => DOMAIN_SIGN_PREIMAGE(req.body.nameHash, req.body.userAddress),
  })
  app.post("/domain/sign", gate, (_req, res) => res.json({ ok: true }))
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

function registerKey(base: string, body: unknown): Promise<Response> {
  return fetch(`${base}/attest/key`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

function signReq(base: string, body: unknown, assertion: string): Promise<Response> {
  return fetch(`${base}/domain/sign`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-app-attest-assertion": assertion },
    body: JSON.stringify(body),
  })
}

function domainOnlyConfig(isTestMode: boolean): AccountServiceConfig {
  return {
    port: 0,
    enabledServices: ["domain"],
    IS_TEST_MODE: isTestMode,
    freeze: false,
    chainId: 31337n,
    registry: ("0x" + "11".repeat(20)) as Address,
    domainOwnerPrivateKey: KEY,
    domainValidityWindowSeconds: 3600,
    reservationLeaseSeconds: 120,
    maxClaimAttempts: 5,
    sponsorshipQuotaMax: 5,
    rateLimitPepper: "test-pepper",
    sponsorshipQuotaWindowSeconds: 86_400,
    paymasterValidityWindowSeconds: 3600,
    paymasterVerificationGasLimit: 100000n,
    paymasterPostOpGasLimit: 50000n,
    acceptedCredentials: ["app-attest"],
  }
}

describe("App-Attest gate ↔ verifier ↔ CAS wiring", () => {
  it("admits a valid assertion, then rejects replay (CAS) and an unknown keyId", async () => {
    const verifier = new AppAttestVerifier(false, store, {
      rootCaPem: await getTestRootCaPem(),
      appId: TEST_APP_ID,
      aaguid: TEST_AAGUID,
    })
    const { keyId, publicKey } = await generateAttestation(ATTEST_KEY_PREIMAGE)
    await store.register(keyId, publicKey)

    const cdh = createHash("sha256").update(DOMAIN_SIGN_PREIMAGE(NAME, ADDR)).digest()
    const assertion = await generateAssertion(cdh, 1)

    await withServer(buildGatedApp(verifier), async (base) => {
      // valid assertion → gate CASes the counter and calls next()
      expect(
        (await signReq(base, { keyId, nameHash: NAME, userAddress: ADDR }, assertion)).status,
      ).toBe(200)
      // replay the same assertion → CAS rowCount === 0 → 401
      expect(
        (await signReq(base, { keyId, nameHash: NAME, userAddress: ADDR }, assertion)).status,
      ).toBe(401)
      // unknown keyId → verifier throws → 401
      expect(
        (
          await signReq(
            base,
            { keyId: "unknown-key", nameHash: NAME, userAddress: ADDR },
            assertion,
          )
        ).status,
      ).toBe(401)
    })
  })

  it("rejects an assertion redirected to a different operation (preimage binding)", async () => {
    const verifier = new AppAttestVerifier(false, store, {
      rootCaPem: await getTestRootCaPem(),
      appId: TEST_APP_ID,
      aaguid: TEST_AAGUID,
    })
    const { keyId, publicKey } = await generateAttestation(ATTEST_KEY_PREIMAGE)
    await store.register(keyId, publicKey)

    // The assertion is bound to (NAME, ADDR) via the DOMAIN_SIGN preimage.
    const cdh = createHash("sha256").update(DOMAIN_SIGN_PREIMAGE(NAME, ADDR)).digest()
    const assertion = await generateAssertion(cdh, 1)
    const OTHER_NAME = ("0x" + "55".repeat(32)) as Hex

    await withServer(buildGatedApp(verifier), async (base) => {
      // submitting it against a different nameHash → gate computes a different
      // preimage → the signature no longer matches → 401 (and the counter is untouched)
      expect(
        (await signReq(base, { keyId, nameHash: OTHER_NAME, userAddress: ADDR }, assertion)).status,
      ).toBe(401)
      // the same assertion against its bound operation still succeeds
      expect(
        (await signReq(base, { keyId, nameHash: NAME, userAddress: ADDR }, assertion)).status,
      ).toBe(200)
    })
  })

  it("re-registering a key does not reset its advanced counter", async () => {
    const verifier = new AppAttestVerifier(false, store, {
      rootCaPem: await getTestRootCaPem(),
      appId: TEST_APP_ID,
      aaguid: TEST_AAGUID,
    })
    const { keyId, attestation } = await generateAttestation(ATTEST_KEY_PREIMAGE)
    const cdh = createHash("sha256").update(DOMAIN_SIGN_PREIMAGE(NAME, ADDR)).digest()
    const assertion = await generateAssertion(cdh, 9)

    await withServer(buildGatedApp(verifier), async (base) => {
      expect((await registerKey(base, { keyId, attestation })).status).toBe(201)
      // advance the counter to 9 through the gate's CAS
      expect(
        (await signReq(base, { keyId, nameHash: NAME, userAddress: ADDR }, assertion)).status,
      ).toBe(200)
      expect((await store.getByKeyId(keyId))?.counter).toBe(9)
      // re-register the same key → counter must be untouched
      expect((await registerKey(base, { keyId, attestation })).status).toBe(201)
      expect((await store.getByKeyId(keyId))?.counter).toBe(9)
    })
  })

  it("with the verifier wired, a missing assertion is 401 (not 503) and /health stays 200", async () => {
    const { app, shutdown } = await createApp(domainOnlyConfig(false))
    try {
      await withServer(app, async (base) => {
        const res = await fetch(`${base}/domain/sign`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ keyId: "d", nameHash: NAME, userAddress: ADDR }),
        })
        expect(res.status).toBe(401)
        expect((await fetch(`${base}/health`)).status).toBe(200)
      })
    } finally {
      await shutdown()
    }
  })
})
