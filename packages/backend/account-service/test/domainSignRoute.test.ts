/**
 * /domain/reserve as the wire sees it: a REAL bootstrap-key credential gate over the real
 * name-policy store, proving the stored key_id carries the gate-verified kind prefix.
 */
import { createHash } from "node:crypto"
import express, { type Express } from "express"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex } from "viem"

import { createPool } from "../src/db/pool.js"
import { PgClaimStore } from "../src/stores/PgClaimStore.js"
import { PgNamePolicyStore } from "../src/stores/PgNamePolicyStore.js"
import { IdentityHasher } from "../src/stores/identityHash.js"
import { DomainService } from "../src/services/domain/domain_service.js"
import { DOMAIN_RESERVE_PREIMAGE, createDomainRouter } from "../src/services/domain/router.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../src/gating/bootstrapKeyCredential.js"
import type { OperatorSigner } from "../src/signers/OperatorSigner.js"
import { disabledLimiters } from "./harness/limiters.js"
import { withServer } from "./harness/withServer.js"

const NAME_HASH = `0x${"ab".repeat(32)}` as Hex
const USER = `0x${"22".repeat(20)}` as Address
const SIG = `0x${"cc".repeat(65)}` as Hex
const bootstrapAccount = privateKeyToAccount(`0x${"42".repeat(32)}` as Hex)
const SUBJECT = bootstrapAccount.address.toLowerCase()

const pool = createPool()
const hasher = new IdentityHasher("test-pepper")

function buildApp(): Express {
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
      reservationHoldSeconds: 1_296_000,
      maxClaimAttempts: 5,
      registrationFee: 0n,
      registrationMin: 0n,
      waivedFee: 0n,
      waivedMin: 0n,
      reducedTermsMax: 0,
    },
    signer,
    new PgClaimStore(pool, hasher),
    new PgNamePolicyStore(pool),
  )
  const app = express()
  app.use(express.json())
  app.use(
    "/domain",
    createDomainRouter(
      service,
      { testMode: false, verifiers: [new BootstrapKeyCredential()] },
      disabledLimiters(),
    ),
  )
  return app
}

async function postReserve(
  base: string,
  body: { keyId: string; nameHash: Hex },
): Promise<Response> {
  const clientDataHash = createHash("sha256")
    .update(DOMAIN_RESERVE_PREIMAGE(body.nameHash))
    .digest()
  const signature = await bootstrapAccount.sign({
    hash: `0x${clientDataHash.toString("hex")}` as Hex,
  })
  return fetch(`${base}/domain/reserve`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [BOOTSTRAP_SIGNATURE_HEADER]: signature,
    },
    body: JSON.stringify(body),
  })
}

beforeEach(async () => {
  await pool.query("TRUNCATE domain_claims")
  await pool.query("TRUNCATE name_reservations")
  await pool.query("TRUNCATE name_blocklist")
})

afterAll(async () => {
  await pool.end()
})

describe("/domain/reserve key_id namespacing", () => {
  it("stores the verified kind prefix without writing a claim", async () => {
    await withServer(buildApp(), async (base) => {
      const res = await postReserve(base, { keyId: SUBJECT, nameHash: NAME_HASH })
      expect(res.status).toBe(200)
      const reservations = await pool.query("SELECT key_id FROM name_reservations")
      expect(reservations.rows).toEqual([{ key_id: `bootstrap-key:${SUBJECT}` }])
      const claims = await pool.query("SELECT COUNT(*)::int AS n FROM domain_claims")
      expect(claims.rows[0].n).toBe(0)
    })
  })

  it("refuses a declared keyId that is not the verified subject: 401, no row", async () => {
    await withServer(buildApp(), async (base) => {
      const res = await postReserve(base, {
        keyId: "0x" + "99".repeat(20),
        nameHash: NAME_HASH,
      })
      expect(res.status).toBe(401)
      const rows = await pool.query("SELECT COUNT(*)::int AS n FROM name_reservations")
      expect(rows.rows[0].n).toBe(0)
    })
  })
})

describe("/domain/reserve name policy", () => {
  it("refuses a blocked name with 403 before writing a reservation", async () => {
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [
      Buffer.from(NAME_HASH.slice(2), "hex"),
    ])
    await withServer(buildApp(), async (base) => {
      const res = await postReserve(base, { keyId: SUBJECT, nameHash: NAME_HASH })
      expect(res.status).toBe(403)
      expect((await res.json()).reason).toBe("name_blocked")
      const rows = await pool.query("SELECT COUNT(*)::int AS n FROM name_reservations")
      expect(rows.rows[0].n).toBe(0)
    })
  })

  it("refuses a name already reserved by a different subject with 409", async () => {
    const other = privateKeyToAccount(`0x${"43".repeat(32)}` as Hex).address.toLowerCase()
    await pool.query(
      `INSERT INTO name_reservations (name_hash, key_id, deadline) VALUES ($1, $2, $3)`,
      [Buffer.from(NAME_HASH.slice(2), "hex"), `bootstrap-key:${other}`, String(2_000_000_000)],
    )
    await withServer(buildApp(), async (base) => {
      const res = await postReserve(base, { keyId: SUBJECT, nameHash: NAME_HASH })
      expect(res.status).toBe(409)
      expect((await res.json()).reason).toBe("name_reserved")
    })
  })
})

describe("GET /domain/available — unauthenticated availability probe", () => {
  it("returns available for an unreserved, unblocked name with no credential", async () => {
    await withServer(buildApp(), async (base) => {
      const res = await fetch(`${base}/domain/available?nameHash=${NAME_HASH}`)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ status: "available" })
    })
  })

  it("returns reserved for a live reservation and blocked for a blocklisted name", async () => {
    await withServer(buildApp(), async (base) => {
      await pool.query(
        `INSERT INTO name_reservations (name_hash, key_id, deadline) VALUES ($1, $2, $3)`,
        [Buffer.from(NAME_HASH.slice(2), "hex"), "bootstrap-key:someone", String(2_000_000_000)],
      )
      const reserved = await fetch(`${base}/domain/available?nameHash=${NAME_HASH}`)
      expect((await reserved.json()).status).toBe("reserved")

      const blockedHash = `0x${"cd".repeat(32)}` as Hex
      await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [
        Buffer.from(blockedHash.slice(2), "hex"),
      ])
      const blocked = await fetch(`${base}/domain/available?nameHash=${blockedHash}`)
      expect((await blocked.json()).status).toBe("blocked")
    })
  })

  it("rejects a malformed nameHash with 400", async () => {
    await withServer(buildApp(), async (base) => {
      const res = await fetch(`${base}/domain/available?nameHash=not-hex`)
      expect(res.status).toBe(400)
    })
  })
})
