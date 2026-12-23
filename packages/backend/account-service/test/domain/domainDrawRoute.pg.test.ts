/**
 * /domain/draw as the wire sees it, then the drawn name through the real /domain/sign gate: the
 * grant the draw minted prices the name reduced with the earned cap closed, and an expired draw
 * prices it standard and stays unspent.
 */
import { createHash } from "node:crypto"
import express, { type Express } from "express"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex } from "viem"

import { createPool } from "../../src/db/pool.js"
import { composeWireNameHash } from "../../src/db/seed/wireNameHash.js"
import { PgClaimStore } from "../../src/stores/PgClaimStore.js"
import { PgNamePolicyStore } from "../../src/stores/PgNamePolicyStore.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"
import type { DomainConfig } from "../../src/services/domain/config.js"
import { DomainService } from "../../src/services/domain/domain_service.js"
import { DRAWN_TAG_SHAPE } from "../../src/services/domain/drawnNames.js"
import { DOMAIN_SIGN_PREIMAGE, createDomainRouter } from "../../src/services/domain/router.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../../src/gating/bootstrapKeyCredential.js"
import type { OperatorSigner } from "../../src/signers/OperatorSigner.js"
import { DRAW_MAX, type AccountServiceLimiters } from "../../src/gating/rateLimiting.js"
import { disabledLimiters, liveLimiters, resetLimiterCounters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

const USER = `0x${"22".repeat(20)}` as Address
const SIG = `0x${"cc".repeat(65)}` as Hex
/** The claim nonce every sign here names: each test claims one name. */
const NONCE = `0x${"00".repeat(31)}07` as Hex
const bootstrapAccount = privateKeyToAccount(`0x${"42".repeat(32)}` as Hex)
const SUBJECT = bootstrapAccount.address.toLowerCase()

const pool = createPool()
const hasher = new IdentityHasher("test-pepper")
const policy = new PgNamePolicyStore(pool)

/** Terms signing on, with the reduced cap closed: only a drawn name can price reduced here. */
const CONFIG: DomainConfig = {
  registry: `0x${"11".repeat(20)}` as Address,
  chainId: 31337n,
  validityWindowSeconds: 3600,
  reservationLeaseSeconds: 120,
  reservationHoldSeconds: 604_800,
  maxClaimAttempts: 5,
  registrationController: `0x${"33".repeat(20)}` as Address,
  registrationFee: 1_000n,
  registrationMin: 10_000n,
  registrationSweepFee: 500n,
  earnedFee: 500n,
  earnedMin: 4_400n,
  ticketFee: 500n,
  ticketMin: 0n,
  earnedTagMax: 0,
}

/** No chain clock, tickets or terms reader; a registry that holds no name. */
const FREE = [undefined, undefined, undefined, async () => false] as const

function buildApp(
  config: DomainConfig = CONFIG,
  limiters: AccountServiceLimiters = disabledLimiters(),
): Express {
  const signer = {
    signTypedData: vi.fn(async () => SIG),
    address: USER,
  } as unknown as OperatorSigner
  const service = new DomainService(config, signer, new PgClaimStore(pool, hasher), policy, ...FREE)
  const app = express()
  app.use(express.json())
  app.use(
    "/domain",
    createDomainRouter(
      service,
      { testMode: false, verifiers: [new BootstrapKeyCredential()] },
      limiters,
    ),
  )
  return app
}

const draw = (base: string, ensDomain = "zk.money"): Promise<Response> =>
  fetch(`${base}/domain/draw`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ensDomain }),
  })

async function postSign(
  base: string,
  body: { nameHash: Hex; grantToken?: string },
): Promise<Response> {
  const clientDataHash = createHash("sha256")
    .update(DOMAIN_SIGN_PREIMAGE(body.nameHash, USER, NONCE))
    .digest()
  const signature = await bootstrapAccount.sign({
    hash: `0x${clientDataHash.toString("hex")}` as Hex,
  })
  return fetch(`${base}/domain/sign`, {
    method: "POST",
    headers: { "content-type": "application/json", [BOOTSTRAP_SIGNATURE_HEADER]: signature },
    body: JSON.stringify({ keyId: SUBJECT, userAddress: USER, nonce: NONCE, ...body }),
  })
}

beforeEach(async () => {
  await pool.query("TRUNCATE domain_claims")
  await pool.query("TRUNCATE name_reservations")
  await pool.query("TRUNCATE name_blocklist")
  await pool.query("TRUNCATE name_grants")
  await pool.query("TRUNCATE terms_grants, golden_tickets, entitlements")
})

afterAll(async () => {
  await pool.end()
})

describe("POST /domain/draw", () => {
  it("draws a tag under the caller's domain, with a grant that prices it reduced past the cap", async () => {
    await withServer(buildApp(), async (base) => {
      const res = await draw(base)
      expect(res.status).toBe(200)
      const drawn = await res.json()
      expect(drawn.tag).toMatch(DRAWN_TAG_SHAPE)
      expect(drawn.nameHash).toBe(composeWireNameHash(drawn.tag, "zk.money"))
      expect(Math.abs(drawn.expiresAt - Date.now() / 1000 - 86_400)).toBeLessThan(60)

      const signed = await postSign(base, {
        nameHash: drawn.nameHash,
        grantToken: drawn.grantToken,
      })
      expect(signed.status).toBe(200)
      const claim = await signed.json()
      expect(claim.terms).toMatchObject({
        reduced: true,
        ticket: false,
        fee: "500",
        minDeposit: "4400",
      })

      const grant = await pool.query("SELECT kind, used_by FROM name_grants")
      expect(grant.rows).toEqual([{ kind: "drawn", used_by: `bootstrap-key:${SUBJECT}` }])
      const terms = await pool.query("SELECT reduced, drawn FROM terms_grants")
      expect(terms.rows).toEqual([{ reduced: true, drawn: true }])
    })
  })

  it("holds a drawn name for its grant: a sign without the token is refused", async () => {
    await withServer(buildApp(), async (base) => {
      const drawn = await (await draw(base)).json()
      const typed = await postSign(base, { nameHash: drawn.nameHash })
      expect(typed.status).toBe(409)
      expect((await typed.json()).reason).toBe("name_reserved")
      const signed = await postSign(base, {
        nameHash: drawn.nameHash,
        grantToken: drawn.grantToken,
      })
      expect(signed.status).toBe(200)
    })
  })

  it("refuses draws past the draw budget", async () => {
    await resetLimiterCounters(pool)
    await withServer(buildApp(CONFIG, liveLimiters(pool)), async (base) => {
      for (let i = 0; i < DRAW_MAX; i++) expect((await draw(base)).status).toBe(200)
      expect((await draw(base)).status).toBe(429)
    })
  })

  it("keeps the drawn price when the sign resumes without the token", async () => {
    await withServer(buildApp(), async (base) => {
      const drawn = await (await draw(base)).json()
      const terms = vi.spyOn(policy, "getOrCreateTerms").mockRejectedValueOnce(new Error("down"))
      const failed = await postSign(base, {
        nameHash: drawn.nameHash,
        grantToken: drawn.grantToken,
      })
      expect(failed.status).toBe(503)
      terms.mockRestore()
      const resumed = await postSign(base, { nameHash: drawn.nameHash })
      expect(resumed.status).toBe(200)
      expect((await resumed.json()).terms).toMatchObject({ reduced: true, fee: "500" })
    })
  })

  it("refuses a drawn name blocklisted after the draw", async () => {
    await withServer(buildApp(), async (base) => {
      const drawn = await (await draw(base)).json()
      await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [
        Buffer.from(drawn.nameHash.slice(2), "hex"),
      ])
      const signed = await postSign(base, {
        nameHash: drawn.nameHash,
        grantToken: drawn.grantToken,
      })
      expect(signed.status).toBe(403)
      expect((await signed.json()).reason).toBe("name_blocked")
    })
  })

  it("prices an expired draw standard and leaves its grant unspent for the sweep", async () => {
    await withServer(buildApp(), async (base) => {
      const drawn = await (await draw(base)).json()
      await pool.query("UPDATE name_grants SET expires_at = now() - interval '1 minute'")

      const signed = await postSign(base, {
        nameHash: drawn.nameHash,
        grantToken: drawn.grantToken,
      })
      expect(signed.status).toBe(200)
      expect((await signed.json()).terms).toMatchObject({ reduced: false, fee: "1000" })
      expect((await pool.query("SELECT used_at FROM name_grants")).rows).toEqual([
        { used_at: null },
      ])

      expect(await policy.deleteExpiredDrawnGrants()).toBe(1)
    })
  })

  it("refuses a domain the profile does not pin, and a malformed one", async () => {
    await withServer(buildApp({ ...CONFIG, ensDomain: "zk.money" }), async (base) => {
      const other = await draw(base, "other.eth")
      expect(other.status).toBe(403)
      expect((await other.json()).reason).toBe("domain_mismatch")
      expect((await draw(base, "ZK.money")).status).toBe(400)
      expect((await draw(base)).status).toBe(200)
    })
  })
})
