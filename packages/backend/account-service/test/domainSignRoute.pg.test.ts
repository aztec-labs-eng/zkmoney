/**
 * /domain/sign as the wire sees it: a REAL bootstrap-key credential gate over the real claim
 * ledger and name-policy store, proving the stored key_id carries the gate-verified kind prefix —
 * the test-mode smoke only ever exercises the `test:` fallback.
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
import { DOMAIN_SIGN_PREIMAGE, createDomainRouter } from "../src/services/domain/router.js"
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
      reservationHoldSeconds: 604_800,
      maxClaimAttempts: 5,
      registrationFee: 0n,
      registrationMin: 0n,
      registrationSweepFee: 0n,
      earnedFee: 0n,
      earnedMin: 0n,
      earnedTagMax: 0,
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

async function postSign(
  base: string,
  body: { keyId: string; nameHash: Hex; userAddress: Address; grantToken?: string },
): Promise<Response> {
  const clientDataHash = createHash("sha256")
    .update(DOMAIN_SIGN_PREIMAGE(body.nameHash, body.userAddress))
    .digest()
  const signature = await bootstrapAccount.sign({
    hash: `0x${clientDataHash.toString("hex")}` as Hex,
  })
  return fetch(`${base}/domain/sign`, {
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
  await pool.query("TRUNCATE name_grants")
})

afterAll(async () => {
  await pool.end()
})

describe("/domain/sign key_id namespacing", () => {
  it("stores the verified kind prefix and a 32-byte address digest", async () => {
    await withServer(buildApp(), async (base) => {
      const res = await postSign(base, { keyId: SUBJECT, nameHash: NAME_HASH, userAddress: USER })
      expect(res.status).toBe(200)
      const rows = await pool.query(
        "SELECT key_id, octet_length(user_address) AS len FROM domain_claims",
      )
      expect(rows.rows).toEqual([{ key_id: `bootstrap-key:${SUBJECT}`, len: 32 }])
    })
  })

  it("refuses a declared keyId that is not the verified subject: 401, no row", async () => {
    await withServer(buildApp(), async (base) => {
      const res = await postSign(base, {
        keyId: "0x" + "99".repeat(20),
        nameHash: NAME_HASH,
        userAddress: USER,
      })
      expect(res.status).toBe(401)
      const rows = await pool.query("SELECT COUNT(*)::int AS n FROM domain_claims")
      expect(rows.rows[0].n).toBe(0)
    })
  })
})

describe("/domain/sign name policy", () => {
  it("refuses a blocked name with 403 before writing a claim row", async () => {
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [
      Buffer.from(NAME_HASH.slice(2), "hex"),
    ])
    await withServer(buildApp(), async (base) => {
      const res = await postSign(base, { keyId: SUBJECT, nameHash: NAME_HASH, userAddress: USER })
      expect(res.status).toBe(403)
      expect((await res.json()).reason).toBe("name_blocked")
      const rows = await pool.query("SELECT COUNT(*)::int AS n FROM domain_claims")
      expect(rows.rows[0].n).toBe(0)
    })
  })

  it("signs a blocked name for a grant minted against it and binds the grant", async () => {
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [
      Buffer.from(NAME_HASH.slice(2), "hex"),
    ])
    await pool.query("INSERT INTO name_grants (token_hash, name_hash) VALUES ($1, $2)", [
      createHash("sha256").update("tok", "utf8").digest(),
      Buffer.from(NAME_HASH.slice(2), "hex"),
    ])
    await withServer(buildApp(), async (base) => {
      const res = await postSign(base, {
        keyId: SUBJECT,
        nameHash: NAME_HASH,
        userAddress: USER,
        grantToken: "tok",
      })
      expect(res.status).toBe(200)
      expect((await res.json()).signature).toBe(SIG)
      const spent = await pool.query("SELECT used_by FROM name_grants")
      expect(spent.rows).toEqual([{ used_by: `bootstrap-key:${SUBJECT}` }])
    })
  })

  it("refuses a blocked name for a grant minted against a different one", async () => {
    const other = `0x${"ef".repeat(32)}` as Hex
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [
      Buffer.from(NAME_HASH.slice(2), "hex"),
    ])
    await pool.query("INSERT INTO name_grants (token_hash, name_hash) VALUES ($1, $2)", [
      createHash("sha256").update("tok", "utf8").digest(),
      Buffer.from(other.slice(2), "hex"),
    ])
    await withServer(buildApp(), async (base) => {
      const res = await postSign(base, {
        keyId: SUBJECT,
        nameHash: NAME_HASH,
        userAddress: USER,
        grantToken: "tok",
      })
      expect(res.status).toBe(403)
      const unspent = await pool.query("SELECT used_at FROM name_grants")
      expect(unspent.rows).toEqual([{ used_at: null }])
    })
  })

  it("refuses a name already reserved by a different subject with 409", async () => {
    const other = privateKeyToAccount(`0x${"43".repeat(32)}` as Hex).address.toLowerCase()
    await pool.query(
      `INSERT INTO name_reservations (name_hash, key_id, deadline) VALUES ($1, $2, $3)`,
      [Buffer.from(NAME_HASH.slice(2), "hex"), `bootstrap-key:${other}`, String(2_000_000_000)],
    )
    await withServer(buildApp(), async (base) => {
      const res = await postSign(base, { keyId: SUBJECT, nameHash: NAME_HASH, userAddress: USER })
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
      expect(await res.json()).toEqual({ status: "available", blocked: false })
    })
  })

  it("returns reserved for a live reservation and blocked for a blocklisted name", async () => {
    await withServer(buildApp(), async (base) => {
      await pool.query(
        `INSERT INTO name_reservations (name_hash, key_id, deadline) VALUES ($1, $2, $3)`,
        [Buffer.from(NAME_HASH.slice(2), "hex"), "bootstrap-key:someone", String(2_000_000_000)],
      )
      const reserved = await fetch(`${base}/domain/available?nameHash=${NAME_HASH}`)
      expect(await reserved.json()).toEqual({ status: "reserved", blocked: false })

      const blockedHash = `0x${"cd".repeat(32)}` as Hex
      await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [
        Buffer.from(blockedHash.slice(2), "hex"),
      ])
      const blocked = await fetch(`${base}/domain/available?nameHash=${blockedHash}`)
      expect(await blocked.json()).toEqual({ status: "blocked", blocked: true })

      await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [
        Buffer.from(NAME_HASH.slice(2), "hex"),
      ])
      const both = await fetch(`${base}/domain/available?nameHash=${NAME_HASH}`)
      expect(await both.json()).toEqual({ status: "reserved", blocked: true })
    })
  })

  it("rejects a malformed nameHash with 400", async () => {
    await withServer(buildApp(), async (base) => {
      const res = await fetch(`${base}/domain/available?nameHash=not-hex`)
      expect(res.status).toBe(400)
    })
  })
})

describe("POST /domain/available — read-only grant probe", () => {
  it("reflects revocation without spending the token", async () => {
    const token = "grant-token"
    const tokenHash = createHash("sha256").update(token).digest()
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [
      Buffer.from(NAME_HASH.slice(2), "hex"),
    ])
    await pool.query("INSERT INTO name_grants (token_hash, name_hash) VALUES ($1, $2)", [
      tokenHash,
      Buffer.from(NAME_HASH.slice(2), "hex"),
    ])
    await withServer(buildApp(), async (base) => {
      const probe = (nameHash: Hex = NAME_HASH) =>
        fetch(`${base}/domain/available`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ nameHash, grantToken: token }),
        })

      const valid = await probe()
      expect(valid.status).toBe(200)
      expect(await valid.json()).toEqual({
        status: "blocked",
        blocked: true,
        grantValid: true,
        grantBound: false,
      })
      expect((await pool.query("SELECT used_at FROM name_grants")).rows[0].used_at).toBeNull()
      expect(await (await probe(`0x${"cd".repeat(32)}` as Hex)).json()).toEqual({
        status: "available",
        blocked: false,
        grantValid: false,
        grantBound: false,
      })

      await pool.query("UPDATE name_grants SET revoked_at = now() WHERE token_hash = $1", [
        tokenHash,
      ])
      const revoked = await probe()
      expect(await revoked.json()).toEqual({
        status: "blocked",
        blocked: true,
        grantValid: false,
        grantBound: false,
      })
    })
  })

  it("shows a bound grant only to its original bootstrap key after its hold expires", async () => {
    const token = "bound-token"
    const tokenHash = createHash("sha256").update(token).digest()
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [
      Buffer.from(NAME_HASH.slice(2), "hex"),
    ])
    await pool.query(
      `INSERT INTO name_grants (token_hash, name_hash, used_at, used_by)
       VALUES ($1, $2, now(), $3)`,
      [tokenHash, Buffer.from(NAME_HASH.slice(2), "hex"), `bootstrap-key:${SUBJECT}`],
    )
    await withServer(buildApp(), async (base) => {
      const probe = (bootstrap?: string) =>
        fetch(`${base}/domain/available`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ nameHash: NAME_HASH, grantToken: token, bootstrap }),
        }).then((res) => res.json())

      expect(await probe()).toEqual({
        status: "blocked",
        blocked: true,
        grantValid: false,
        grantBound: true,
      })
      expect(await probe(privateKeyToAccount(`0x${"43".repeat(32)}` as Hex).address)).toEqual({
        status: "blocked",
        blocked: true,
        grantValid: false,
        grantBound: true,
      })
      expect(await probe(SUBJECT.toUpperCase().replace("0X", "0x"))).toEqual({
        status: "blocked",
        blocked: true,
        grantValid: true,
        grantBound: true,
      })
    })
  })
})
