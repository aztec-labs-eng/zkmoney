/**
 * /domain/sign as the wire sees it: a REAL X-session credential gate over the real claim ledger,
 * proving the stored key_id carries the gate-verified kind prefix — the test-mode smoke only ever
 * exercises the `test:` fallback.
 */
import { createHash } from "node:crypto"
import type { AddressInfo } from "node:net"
import express, { type Express } from "express"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"

import { createPool } from "../src/db/pool.js"
import { PgClaimStore } from "../src/stores/PgClaimStore.js"
import { IdentityHasher } from "../src/stores/identityHash.js"
import { DomainService } from "../src/services/domain/domain_service.js"
import { DOMAIN_SIGN_PREIMAGE, createDomainRouter } from "../src/services/domain/router.js"
import { XSessionCredential, subjectForXUser } from "../src/gating/xSessionCredential.js"
import type { OperatorSigner } from "../src/signers/OperatorSigner.js"
import { fakeSessionStore, generateSessionKeys, xSessionHeaders } from "./harness/xSession.js"
import { disabledLimiters } from "./harness/limiters.js"

const NAME_HASH = `0x${"ab".repeat(32)}` as Hex
const USER = `0x${"22".repeat(20)}` as Address
const SIG = `0x${"cc".repeat(65)}` as Hex
const X_SUBJECT = subjectForXUser("42")

const pool = createPool()
const hasher = new IdentityHasher("test-pepper")
const keys = generateSessionKeys()

function buildApp(): Express {
  const sessions = fakeSessionStore(X_SUBJECT, keys.jwk)
  const signer = {
    signTypedData: vi.fn(async () => SIG),
    address: USER,
  } as unknown as OperatorSigner
  const service = new DomainService(
    {
      registry: `0x${"11".repeat(20)}` as Address,
      chainId: 31337n,
      validityWindowSeconds: 3600,
      reservationLeaseSeconds: 120,
      maxClaimAttempts: 5,
    },
    signer,
    new PgClaimStore(pool, hasher),
  )
  const app = express()
  app.use(express.json())
  app.use(
    "/domain",
    createDomainRouter(
      service,
      { testMode: false, verifiers: [new XSessionCredential(sessions.store as never)] },
      disabledLimiters(),
    ),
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
    await new Promise((r) => server.close(r))
  }
}

function postSign(
  base: string,
  body: { keyId: string; nameHash: Hex; userAddress: Address },
  counter: number,
): Promise<Response> {
  const clientDataHash = createHash("sha256")
    .update(DOMAIN_SIGN_PREIMAGE(body.nameHash, body.userAddress))
    .digest()
  return fetch(`${base}/domain/sign`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...xSessionHeaders(keys.privateKey, counter, clientDataHash),
    },
    body: JSON.stringify(body),
  })
}

beforeEach(async () => {
  await pool.query("TRUNCATE domain_claims")
})

afterAll(async () => {
  await pool.end()
})

describe("/domain/sign key_id namespacing", () => {
  it("stores the verified kind prefix and a 32-byte address digest", async () => {
    await withServer(buildApp(), async (base) => {
      const res = await postSign(
        base,
        { keyId: X_SUBJECT, nameHash: NAME_HASH, userAddress: USER },
        1,
      )
      expect(res.status).toBe(200)
      const rows = await pool.query(
        "SELECT key_id, octet_length(user_address) AS len FROM domain_claims",
      )
      expect(rows.rows).toEqual([{ key_id: `x-session:${X_SUBJECT}`, len: 32 }])
    })
  })

  it("refuses a declared keyId that is not the verified subject: 401, no row", async () => {
    await withServer(buildApp(), async (base) => {
      const res = await postSign(
        base,
        { keyId: "someone-else", nameHash: NAME_HASH, userAddress: USER },
        1,
      )
      expect(res.status).toBe(401)
      const rows = await pool.query("SELECT COUNT(*)::int AS n FROM domain_claims")
      expect(rows.rows[0].n).toBe(0)
    })
  })
})
