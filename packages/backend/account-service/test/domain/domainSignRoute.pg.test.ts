/**
 * /domain/sign as the wire sees it: a REAL bootstrap-key credential gate over the real claim
 * ledger and name-policy store, proving the stored key_id carries the gate-verified kind prefix —
 * the test-mode smoke only ever exercises the `test:` fallback — and that the claim carries the
 * nonce the request names, which no two claims in the ledger share.
 */
import { createHash } from "node:crypto"
import express, { type Express } from "express"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts"
import { verifyTypedData, type Address, type Hex } from "viem"
import { BN254_FR_MODULUS } from "@obsidion/core/constants"
import { buildNameClaimTypedData } from "@obsidion/l1-contracts/name_registry.js"

import { createPool } from "../../src/db/pool.js"
import { PgClaimStore } from "../../src/stores/PgClaimStore.js"
import { PgNamePolicyStore } from "../../src/stores/PgNamePolicyStore.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"
import { DomainService } from "../../src/services/domain/domain_service.js"
import { DOMAIN_SIGN_PREIMAGE, createDomainRouter } from "../../src/services/domain/router.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../../src/gating/bootstrapKeyCredential.js"
import { OperatorSigner } from "../../src/signers/OperatorSigner.js"
import { disabledLimiters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

const NAME_HASH = `0x${"ab".repeat(32)}` as Hex
const OTHER_NAME = `0x${"ef".repeat(32)}` as Hex
const USER = `0x${"22".repeat(20)}` as Address
const SIG = `0x${"cc".repeat(65)}` as Hex
const REGISTRY = `0x${"11".repeat(20)}` as Address
const CHAIN_ID = 31337n
const VALIDITY_SECONDS = 3600
const bootstrapAccount = privateKeyToAccount(`0x${"42".repeat(32)}` as Hex)
const otherAccount = privateKeyToAccount(`0x${"43".repeat(32)}` as Hex)
const SUBJECT = bootstrapAccount.address.toLowerCase()
/** A claim nonce as the wire carries it. */
const field = (n: bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`
const NONCE = field(7n)

const pool = createPool()
const hasher = new IdentityHasher("test-pepper")

function buildApp(
  opts: {
    /** The domain owner's key; a stub that answers SIG by default. */
    signer?: OperatorSigner
    /** The chain clock claims are signed against; wall time by default. */
    clock?: () => Promise<number>
  } = {},
): Express {
  const signer =
    opts.signer ??
    ({ signTypedData: vi.fn(async () => SIG), address: USER } as unknown as OperatorSigner)
  const service = new DomainService(
    {
      registry: REGISTRY,
      chainId: CHAIN_ID,
      validityWindowSeconds: VALIDITY_SECONDS,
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
      { testMode: false, verifiers: [new BootstrapKeyCredential()] },
      disabledLimiters(),
    ),
  )
  return app
}

/** The bootstrap-key credential: `account`'s signature over a request's preimage. */
const credentialOver = (preimage: string, account = bootstrapAccount): Promise<Hex> =>
  account.sign({ hash: `0x${createHash("sha256").update(preimage).digest("hex")}` as Hex })

const post = (base: string, body: unknown, credential?: Hex): Promise<Response> =>
  fetch(`${base}/domain/sign`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(credential ? { [BOOTSTRAP_SIGNATURE_HEADER]: credential } : {}),
    },
    body: JSON.stringify(body),
  })

/** A request as the wallet sends it, signed by `account` over NONCE unless the body names one. */
async function postSign(
  base: string,
  body: { keyId: string; nameHash: Hex; userAddress: Address; nonce?: Hex; grantToken?: string },
  account = bootstrapAccount,
): Promise<Response> {
  const request = { nonce: NONCE, ...body }
  const preimage = DOMAIN_SIGN_PREIMAGE(request.nameHash, request.userAddress, request.nonce)
  return post(base, request, await credentialOver(preimage, account))
}

/** `account` asking for `nameHash` under its own key and `nonce`. */
const signAs = (base: string, account: PrivateKeyAccount, nameHash: Hex, nonce: Hex) =>
  postSign(
    base,
    { keyId: account.address.toLowerCase(), nameHash, userAddress: USER, nonce },
    account,
  )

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
    await pool.query("INSERT INTO name_blocklist (name_hash) VALUES ($1)", [
      Buffer.from(NAME_HASH.slice(2), "hex"),
    ])
    await pool.query("INSERT INTO name_grants (token_hash, name_hash) VALUES ($1, $2)", [
      createHash("sha256").update("tok", "utf8").digest(),
      Buffer.from(OTHER_NAME.slice(2), "hex"),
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
    const other = otherAccount.address.toLowerCase()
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

describe("/domain/sign claim nonce", () => {
  const claimRows = () =>
    pool.query<{ key_id: string; nonce: string; attempts: number }>(
      "SELECT key_id, nonce::text AS nonce, attempts FROM domain_claims ORDER BY key_id",
    )

  it("signs a preimage pinned to the wallet client's", () => {
    expect(DOMAIN_SIGN_PREIMAGE("0xAB", "0xCd", "0xEf")).toBe(
      "OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:0xab:0xcd:0xef",
    )
  })

  it("signs the NameClaim over the nonce the request names, up to the largest field element", async () => {
    const owner = privateKeyToAccount(`0x${"44".repeat(32)}` as Hex)
    const signer = await OperatorSigner.fromKeyMaterial({
      label: "domain-owner",
      privateKey: `0x${"44".repeat(32)}`,
    })
    const nonce = BN254_FR_MODULUS - 1n
    await withServer(buildApp({ signer }), async (base) => {
      const res = await signAs(base, bootstrapAccount, NAME_HASH, field(nonce))
      expect(res.status).toBe(200)
      const claim = await res.json()
      expect(claim.nonce).toBe(nonce.toString())
      const signedByOwner = await verifyTypedData({
        address: owner.address,
        ...buildNameClaimTypedData({
          chainId: CHAIN_ID,
          nameRegistry: REGISTRY,
          nameHash: NAME_HASH,
          userAddress: USER,
          nonce,
          deadline: BigInt(claim.deadline),
        }),
        signature: claim.signature,
      })
      expect(signedByOwner).toBe(true)
    })
  })

  it.each([
    ["none", undefined],
    ["a number", 7],
    ["a decimal string", "7"],
    ["hex without its prefix", "11".repeat(32)],
    ["31 bytes", `0x${"11".repeat(31)}`],
    ["33 bytes", `0x${"11".repeat(33)}`],
    ["non-hex digits", `0x${"zz".repeat(32)}`],
    ["zero", field(0n)],
    ["the field modulus", field(BN254_FR_MODULUS)],
    ["a value past the field", `0x${"ff".repeat(32)}`],
  ])("rejects a request whose nonce is %s with 400, before any write", async (_, nonce) => {
    await withServer(buildApp(), async (base) => {
      const res = await post(base, {
        keyId: SUBJECT,
        nameHash: NAME_HASH,
        userAddress: USER,
        nonce,
      })
      expect(res.status).toBe(400)
      expect((await res.json()).details).toEqual([expect.objectContaining({ field: "nonce" })])
      expect((await claimRows()).rows).toEqual([])
    })
  })

  it.each([
    ["another nonce", DOMAIN_SIGN_PREIMAGE(NAME_HASH, USER, NONCE)],
    ["no nonce", `OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:${NAME_HASH}:${USER}`],
  ])(
    "refuses a credential signed over %s: 401, and the ledger keeps its claim",
    async (_, signed) => {
      await withServer(buildApp(), async (base) => {
        const request = { keyId: SUBJECT, nameHash: NAME_HASH, userAddress: USER }
        expect((await postSign(base, request)).status).toBe(200)

        const replayed = await post(
          base,
          { ...request, nonce: field(8n) },
          await credentialOver(signed),
        )
        expect(replayed.status).toBe(401)
        expect((await claimRows()).rows).toEqual([
          { key_id: `bootstrap-key:${SUBJECT}`, nonce: "7", attempts: 1 },
        ])
      })
    },
  )

  it("replays the stored claim to a repeat under its nonce while the claim is in its window", async () => {
    let now = 1_800_000_000
    await withServer(buildApp({ clock: async () => now }), async (base) => {
      const first = await (await signAs(base, bootstrapAccount, NAME_HASH, NONCE)).json()
      expect(first).toMatchObject({ nonce: "7", deadline: String(now + VALIDITY_SECONDS) })

      now += 60
      const again = await signAs(base, bootstrapAccount, NAME_HASH, NONCE)
      expect(again.status).toBe(200)
      expect(await again.json()).toEqual(first)
      expect((await claimRows()).rows).toMatchObject([{ nonce: "7", attempts: 1 }])
    })
  })

  it("re-signs a lapsed claim under its stored nonce, inside the same hold", async () => {
    let now = 1_800_000_000
    await withServer(buildApp({ clock: async () => now }), async (base) => {
      const first = await (await signAs(base, bootstrapAccount, NAME_HASH, NONCE)).json()

      // Past the claim's window, far inside the seven-day hold.
      now += 2 * VALIDITY_SECONDS
      const again = await signAs(base, bootstrapAccount, NAME_HASH, NONCE)
      expect(again.status).toBe(200)
      expect(await again.json()).toMatchObject({
        nonce: "7",
        deadline: String(now + VALIDITY_SECONDS),
        hold: first.hold,
      })
    })
  })

  it("re-reserves a held name under a fresh nonce, and never returns to the one it replaced", async () => {
    await withServer(buildApp(), async (base) => {
      const first = await (await signAs(base, bootstrapAccount, NAME_HASH, NONCE)).json()

      const moved = await signAs(base, bootstrapAccount, NAME_HASH, field(8n))
      expect(moved.status).toBe(200)
      expect(await moved.json()).toMatchObject({ nonce: "8", hold: first.hold })

      const back = await signAs(base, bootstrapAccount, NAME_HASH, NONCE)
      expect(back.status).toBe(409)
      expect((await back.json()).reason).toBe("claim_nonce_taken")
      expect((await signAs(base, bootstrapAccount, NAME_HASH, field(8n))).status).toBe(200)
      // One attempt for the first claim and one for the move; the refusal and the replay cost none.
      expect((await claimRows()).rows).toMatchObject([{ nonce: "8", attempts: 2 }])
    })
  })

  it("refuses another key a claim's nonce until the retention sweep deletes the claim", async () => {
    // Signed two days ago: the claim is past its deadline and the sweep's grace on the chain clock.
    const twoDaysAgo = Math.floor(Date.now() / 1000) - 2 * 86_400
    await withServer(buildApp({ clock: async () => twoDaysAgo }), async (base) => {
      expect((await signAs(base, bootstrapAccount, NAME_HASH, NONCE)).status).toBe(200)

      const taken = await signAs(base, otherAccount, OTHER_NAME, NONCE)
      expect(taken.status).toBe(409)
      expect((await taken.json()).reason).toBe("claim_nonce_taken")
      expect((await claimRows()).rows).toMatchObject([{ key_id: `bootstrap-key:${SUBJECT}` }])

      await pool.query("UPDATE domain_claims SET created_at = now() - interval '2 days'")
      expect(await new PgClaimStore(pool, hasher).cleanupExpired()).toBe(1)
      expect((await signAs(base, otherAccount, OTHER_NAME, NONCE)).status).toBe(200)
    })
  })

  it("gives one nonce to exactly one of two keys that ask for it at once", async () => {
    await withServer(buildApp(), async (base) => {
      const answers = await Promise.all([
        signAs(base, bootstrapAccount, NAME_HASH, NONCE),
        signAs(base, otherAccount, OTHER_NAME, NONCE),
      ])
      expect(answers.map((res) => res.status).sort()).toEqual([200, 409])
      const refused = answers.find((res) => res.status === 409)!
      expect((await refused.json()).reason).toBe("claim_nonce_taken")
      expect((await claimRows()).rows).toMatchObject([{ nonce: "7" }])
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
      expect(await valid.json()).toMatchObject({
        status: "blocked",
        grantValid: true,
        grantBound: false,
      })
      expect((await pool.query("SELECT used_at FROM name_grants")).rows[0].used_at).toBeNull()

      await pool.query("UPDATE name_grants SET revoked_at = now() WHERE token_hash = $1", [
        tokenHash,
      ])
      const revoked = await probe()
      expect(await revoked.json()).toMatchObject({
        status: "blocked",
        grantValid: false,
        grantBound: false,
      })
    })
  })

  it("validates a bound grant only for its original bootstrap key", async () => {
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

      expect(await probe()).toMatchObject({ grantValid: false, grantBound: true })
      expect(await probe(otherAccount.address)).toMatchObject({
        grantValid: false,
        grantBound: true,
      })
      expect(await probe(SUBJECT.toUpperCase().replace("0X", "0x"))).toMatchObject({
        grantValid: true,
        grantBound: true,
      })
    })
  })
})
