/**
 * /domain/reservation through the real bootstrap-key gate over the real claim ledger: a key reads
 * back exactly the names its own /domain/sign calls claimed, and nothing else.
 */
import { createHash } from "node:crypto"
import express, { type Express } from "express"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts"
import type { Address, Hex } from "viem"
import type { Pool } from "pg"

import { createPool } from "../../src/db/pool.js"
import { PgClaimStore } from "../../src/stores/PgClaimStore.js"
import { PgNamePolicyStore } from "../../src/stores/PgNamePolicyStore.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"
import { DomainService } from "../../src/services/domain/domain_service.js"
import {
  DOMAIN_RESERVATION_PREIMAGE,
  DOMAIN_SIGN_PREIMAGE,
  RESERVATION_FRESHNESS_SECONDS,
  createDomainRouter,
} from "../../src/services/domain/router.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../../src/gating/bootstrapKeyCredential.js"
import type { OperatorSigner } from "../../src/signers/OperatorSigner.js"
import { ONBOARDING_GATED_MAX, ONBOARDING_REQUEST_MAX } from "../../src/gating/rateLimiting.js"
import { disabledLimiters, liveLimiters, resetLimiterCounters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

const NAME_A = `0x${"ab".repeat(32)}` as Hex
const NAME_B = `0x${"cd".repeat(32)}` as Hex
const USER = `0x${"22".repeat(20)}` as Address
const SIG = `0x${"cc".repeat(65)}` as Hex
const HOLD_SECONDS = 604_800
/** A hold's end as the route reports it: unix seconds, decimal. */
const HOLD = { deadline: expect.stringMatching(/^\d+$/) }
const alice = privateKeyToAccount(`0x${"42".repeat(32)}` as Hex)
const bob = privateKeyToAccount(`0x${"43".repeat(32)}` as Hex)
const subjectOf = (a: PrivateKeyAccount) => a.address.toLowerCase()

const pool = createPool()
const hasher = new IdentityHasher("test-pepper")

function buildApp(
  opts: {
    testMode?: boolean
    claimsPool?: Pool
    live?: boolean
    signerFailsOnce?: boolean
    /** The chain clock claims are signed against; wall time by default. */
    clock?: () => Promise<number>
  } = {},
): Express {
  const signTypedData = vi.fn(async () => SIG)
  if (opts.signerFailsOnce) signTypedData.mockRejectedValueOnce(new Error("signer unavailable"))
  const signer = { signTypedData, address: USER } as unknown as OperatorSigner
  const service = new DomainService(
    {
      registry: `0x${"11".repeat(20)}` as Address,
      chainId: 31337n,
      validityWindowSeconds: 3600,
      reservationLeaseSeconds: 120,
      reservationHoldSeconds: HOLD_SECONDS,
      maxClaimAttempts: 5,
      registrationFee: 0n,
      registrationMin: 0n,
      earnedFee: 0n,
      earnedMin: 0n,
      earnedTagMax: 0,
    },
    signer,
    new PgClaimStore(opts.claimsPool ?? pool, hasher),
    new PgNamePolicyStore(pool),
    opts.clock,
    undefined,
    undefined,
    async () => false,
  )
  const app = express()
  app.use(express.json())
  app.use(
    "/domain",
    createDomainRouter(
      service,
      { testMode: opts.testMode ?? false, verifiers: [new BootstrapKeyCredential()] },
      opts.live ? liveLimiters(pool) : disabledLimiters(),
    ),
  )
  return app
}

const signatureOver = async (account: PrivateKeyAccount, preimage: string): Promise<Hex> =>
  account.sign({ hash: `0x${createHash("sha256").update(preimage).digest("hex")}` as Hex })

const now = () => Math.floor(Date.now() / 1000)

async function lookup(
  base: string,
  body: { keyId: string; timestamp: number },
  signature?: Hex,
): Promise<Response> {
  return fetch(`${base}/domain/reservation`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(signature ? { [BOOTSTRAP_SIGNATURE_HEADER]: signature } : {}),
    },
    body: JSON.stringify(body),
  })
}

async function signedLookup(
  base: string,
  account: PrivateKeyAccount,
  timestamp = now(),
): Promise<Response> {
  const keyId = subjectOf(account)
  const signature = await signatureOver(account, DOMAIN_RESERVATION_PREIMAGE(keyId, timestamp))
  return lookup(base, { keyId, timestamp }, signature)
}

async function claim(
  base: string,
  account: PrivateKeyAccount,
  nameHash: Hex,
  expectedStatus = 200,
): Promise<void> {
  const signature = await signatureOver(account, DOMAIN_SIGN_PREIMAGE(nameHash, USER))
  const res = await fetch(`${base}/domain/sign`, {
    method: "POST",
    headers: { "content-type": "application/json", [BOOTSTRAP_SIGNATURE_HEADER]: signature },
    body: JSON.stringify({ keyId: subjectOf(account), nameHash, userAddress: USER }),
  })
  expect(res.status).toBe(expectedStatus)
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

describe("POST /domain/reservation", () => {
  it("signs a preimage pinned to the wallet client's", () => {
    expect(
      DOMAIN_RESERVATION_PREIMAGE("0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf", 1_789_500_000),
    ).toBe(
      "OBSIDION_ACCT_AUTH_V1:DOMAIN_RESERVATION:0x7e5f4552091a69125d5dfcb7b8c2659029395bdf:1789500000",
    )
  })

  it("returns every name the verified key claimed through /domain/sign", async () => {
    await withServer(buildApp(), async (base) => {
      await claim(base, alice, NAME_A)
      await claim(base, alice, NAME_B)

      const res = await signedLookup(base, alice)
      expect(res.status).toBe(200)
      const { nameHashes, issued } = (await res.json()) as {
        nameHashes: Hex[]
        issued: { nameHash: Hex; hold: { deadline: string } }[]
      }
      expect([...nameHashes].sort()).toEqual([NAME_A, NAME_B].sort())
      expect(issued.map((i) => i.nameHash).sort()).toEqual([NAME_A, NAME_B].sort())
      expect(issued.map((i) => i.hold)).toEqual([HOLD, HOLD])
    })
  })

  it("keeps listing an issued name after the claim ledger swept it, while the hold lives", async () => {
    // Signed two days ago: the claim (one hour) is long past its deadline and retention grace,
    // the hold (seven days) is not.
    const twoDaysAgo = Math.floor(Date.now() / 1000) - 2 * 86_400
    await withServer(buildApp({ clock: async () => twoDaysAgo }), async (base) => {
      await claim(base, alice, NAME_A)
      await pool.query("UPDATE domain_claims SET created_at = now() - interval '2 days'")
      expect(await new PgClaimStore(pool, hasher).cleanupExpired()).toBe(1)
      const hold = await pool.query<{ live: boolean }>(
        "SELECT deadline > EXTRACT(EPOCH FROM now()) AS live FROM name_reservations",
      )
      expect(hold.rows).toEqual([{ live: true }])

      const res = await signedLookup(base, alice)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        nameHashes: [],
        issued: [{ nameHash: NAME_A, hold: { deadline: String(twoDaysAgo + HOLD_SECONDS) } }],
      })
    })
  })

  it("leaves out a hold that lapsed, stamped or not", async () => {
    let now = Math.floor(Date.now() / 1000) - 8 * 86_400
    await withServer(buildApp({ clock: async () => now }), async (base) => {
      await claim(base, alice, NAME_A)
      now += 8 * 86_400

      const res = await signedLookup(base, alice)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ nameHashes: [NAME_A], issued: [] })
    })
  })

  it("lists a claim whose sign failed, but not among the issued ones", async () => {
    await withServer(buildApp({ signerFailsOnce: true }), async (base) => {
      await claim(base, alice, NAME_A, 500)
      const rows = await pool.query("SELECT status, signature FROM domain_claims")
      expect(rows.rows).toEqual([{ status: "reserved", signature: null }])

      const res = await signedLookup(base, alice)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ nameHashes: [NAME_A], issued: [] })
    })
  })

  it("returns an empty list for a key with no claims, and never another key's names", async () => {
    await withServer(buildApp(), async (base) => {
      await claim(base, bob, NAME_A)

      const res = await signedLookup(base, alice)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ nameHashes: [], issued: [] })
    })
  })

  it("writes nothing", async () => {
    await withServer(buildApp(), async (base) => {
      await claim(base, alice, NAME_A)
      const before = await pool.query("SELECT * FROM domain_claims")
      await signedLookup(base, alice)
      const after = await pool.query("SELECT * FROM domain_claims")
      expect(after.rows).toEqual(before.rows)
    })
  })

  it("answers an unsigned well-formed request with 401 missing credentials", async () => {
    await withServer(buildApp(), async (base) => {
      const res = await lookup(base, { keyId: subjectOf(alice), timestamp: now() })
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ error: "missing credentials" })
    })
  })

  it("refuses a keyId that is not the signing key", async () => {
    await withServer(buildApp(), async (base) => {
      await claim(base, bob, NAME_A)
      const timestamp = now()
      const signature = await signatureOver(
        alice,
        DOMAIN_RESERVATION_PREIMAGE(subjectOf(bob), timestamp),
      )
      const res = await lookup(base, { keyId: subjectOf(bob), timestamp }, signature)
      expect(res.status).toBe(401)
    })
  })

  it("refuses a signature minted for /domain/sign", async () => {
    await withServer(buildApp(), async (base) => {
      const signature = await signatureOver(alice, DOMAIN_SIGN_PREIMAGE(NAME_A, USER))
      const res = await lookup(base, { keyId: subjectOf(alice), timestamp: now() }, signature)
      expect(res.status).toBe(401)
    })
  })

  it("refuses a correctly signed timestamp outside the freshness bound, either side", async () => {
    await withServer(buildApp(), async (base) => {
      const stale = await signedLookup(base, alice, now() - RESERVATION_FRESHNESS_SECONDS - 5)
      expect(stale.status).toBe(401)
      const future = await signedLookup(base, alice, now() + RESERVATION_FRESHNESS_SECONDS + 5)
      expect(future.status).toBe(401)
      expect((await signedLookup(base, alice, now() - 60)).status).toBe(200)
    })
  })

  it("rejects a malformed body with 400", async () => {
    await withServer(buildApp(), async (base) => {
      const res = await fetch(`${base}/domain/reservation`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ keyId: subjectOf(alice), timestamp: "soon" }),
      })
      expect(res.status).toBe(400)
    })
  })

  it("answers 503 when the claim ledger is unreadable", async () => {
    const broken = {
      query: async () => {
        throw new Error("connection terminated")
      },
    } as unknown as Pool
    await withServer(buildApp({ claimsPool: broken }), async (base) => {
      expect((await signedLookup(base, alice)).status).toBe(503)
    })
  })
})

describe("POST /domain/reservation behind the live limiters", () => {
  const nameAt = (i: number) => `0x${(i + 1).toString(16).padStart(64, "0")}` as Hex

  beforeEach(async () => {
    await resetLimiterCounters(pool)
  })

  it("never spends the name budget, and shares the request ceiling with /domain/sign", async () => {
    const limiterErrors = vi.spyOn(console, "error")
    try {
      await withServer(buildApp({ live: true }), async (base) => {
        const lookups = ONBOARDING_GATED_MAX + 3
        for (let i = 0; i < lookups; i++) {
          expect((await signedLookup(base, alice)).status).toBe(200)
        }
        // The name budget is untouched: a signup can still claim every name it is allowed.
        for (let i = 0; i < ONBOARDING_GATED_MAX; i++) await claim(base, alice, nameAt(i))

        const used = lookups + ONBOARDING_GATED_MAX
        for (let i = used; i < ONBOARDING_REQUEST_MAX; i++) {
          expect((await signedLookup(base, alice)).status).toBe(200)
        }
        expect((await signedLookup(base, alice)).status).toBe(429)
        const signature = await signatureOver(alice, DOMAIN_SIGN_PREIMAGE(nameAt(0), USER))
        const sign = await fetch(`${base}/domain/sign`, {
          method: "POST",
          headers: { "content-type": "application/json", [BOOTSTRAP_SIGNATURE_HEADER]: signature },
          body: JSON.stringify({ keyId: subjectOf(alice), nameHash: nameAt(0), userAddress: USER }),
        })
        expect(sign.status).toBe(429)
      })
      // express-rate-limit only logs its validation failures (store reuse, double counting).
      const validation = limiterErrors.mock.calls.filter((call) =>
        String(call[0]).includes("ERR_ERL"),
      )
      expect(validation).toEqual([])
    } finally {
      limiterErrors.mockRestore()
    }
  })
})

describe("POST /domain/reservation under test mode", () => {
  it("reads the claims test-mode /domain/sign stamped for the same keyId", async () => {
    await withServer(buildApp({ testMode: true }), async (base) => {
      const signed = await fetch(`${base}/domain/sign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ keyId: "k", nameHash: NAME_A, userAddress: USER }),
      })
      expect(signed.status).toBe(200)

      const res = await lookup(base, { keyId: "k", timestamp: now() })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        nameHashes: [NAME_A],
        issued: [{ nameHash: NAME_A, hold: HOLD }],
      })
    })
  })
})
