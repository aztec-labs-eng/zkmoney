/**
 * POST /domain/eligibility/claim over a real bootstrap-key gate, the real bb.js verifier and a proof the sdk
 * eligibility test produced (ELIGIBILITY_FIXTURE_OUT), bound to the 0x42…42 key.
 */
import { createHash, randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import express, { type Express } from "express"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import type { Hex } from "viem"

import { createPool } from "../../src/db/pool.js"
import { PgEligibilityClaimStore } from "../../src/eligibility/PgEligibilityClaimStore.js"
import { PAST_USER_PREIMAGE, createPastUserRouter } from "../../src/eligibility/router.js"
import { HttpError } from "../../src/httpError.js"
import { PgNamePolicyStore } from "../../src/stores/PgNamePolicyStore.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../../src/gating/bootstrapKeyCredential.js"
import { disabledLimiters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../fixtures/eligibility.json"), "utf-8"),
) as { proof: Hex; publicInputs: Hex[] }
const [root, , , nullifier] = fixture.publicInputs as [Hex, Hex, Hex, Hex, Hex]

const bootstrap = privateKeyToAccount(`0x${"42".repeat(32)}` as Hex)
const stranger = privateKeyToAccount(`0x${"43".repeat(32)}` as Hex)
const pool = createPool()
const store = new PgEligibilityClaimStore(pool)
const policy = new PgNamePolicyStore(pool)

function buildApp(configuredRoot: Hex = root): Express {
  const app = express()
  app.use(express.json({ limit: "200kb" }))
  app.use(
    "/domain",
    createPastUserRouter(
      { testMode: false, verifiers: [new BootstrapKeyCredential()] },
      disabledLimiters().pastUser,
      { root: configuredRoot, store },
    ),
  )
  return app
}

async function claim(base: string, signer: typeof bootstrap, publicInputs = fixture.publicInputs) {
  const preimage = PAST_USER_PREIMAGE(publicInputs[3]!, publicInputs[2]!)
  const hash = createHash("sha256").update(preimage, "utf-8").digest()
  const res = await fetch(`${base}/domain/eligibility/claim`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [BOOTSTRAP_SIGNATURE_HEADER]: await signer.sign({ hash: `0x${hash.toString("hex")}` }),
    },
    body: JSON.stringify({
      keyId: signer.address.toLowerCase(),
      proof: fixture.proof,
      publicInputs,
    }),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

afterAll(async () => {
  await pool.end()
})

describe("POST /domain/eligibility/claim", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE eligibility_claims, entitlements")
  })

  it("verifies the proof, burns the nullifier, and grants the zkmoney entitlement", async () => {
    await withServer(buildApp(), async (base) => {
      expect(await claim(base, bootstrap)).toEqual({ status: 200, json: { status: "created" } })
      expect(await policy.entitlementFor(bootstrap.address)).toBe("zkmoney")
      expect(await claim(base, bootstrap)).toEqual({ status: 200, json: { status: "repeat" } })
    })
  }, 60_000)

  it("refuses a nullifier the campaign already burned", async () => {
    expect(await store.importClaims([{ category: 1, nullifier: BigInt(nullifier) }])).toBe(1)
    await withServer(buildApp(), async (base) => {
      expect(await claim(base, bootstrap)).toEqual({
        status: 409,
        json: { error: "past_user_claimed" },
      })
      expect(await policy.entitlementFor(bootstrap.address)).toBeUndefined()
    })
  }, 60_000)

  it("refuses a proof bound to another owner, or against another root", async () => {
    await withServer(buildApp(), async (base) => {
      expect((await claim(base, stranger)).json.error).toBe("past_user_owner_mismatch")
      const rebound = [...fixture.publicInputs]
      rebound[2] = `0x${stranger.address.slice(2).toLowerCase().padStart(64, "0")}`
      expect((await claim(base, stranger, rebound)).json.error).toBe("past_user_invalid")
    })
    await withServer(buildApp(`0x${"11".repeat(32)}`), async (base) => {
      expect((await claim(base, bootstrap)).json.error).toBe("past_user_root_mismatch")
    })
    expect(await policy.entitlementFor(stranger.address)).toBeUndefined()
  }, 60_000)

  it("refuses a proof with no address nullifier, as builds before it sent", async () => {
    await withServer(buildApp(), async (base) => {
      expect((await claim(base, bootstrap, fixture.publicInputs.slice(0, 4))).status).toBe(400)
    })
    expect(await policy.entitlementFor(bootstrap.address)).toBeUndefined()
  }, 60_000)
})

const NAME = `0x${"ab".repeat(32)}` as Hex
const sha = (token: string) => createHash("sha256").update(token, "utf8").digest()
const nullifierBytes = (n: bigint) => Buffer.from(n.toString(16).padStart(64, "0"), "hex")

/** The grant the service mints, minus the registry read: an earned grant on the policy store. */
async function mintGrant(nameHash: Hex, earnedBy: bigint) {
  const grantToken = randomBytes(24).toString("base64url")
  const expiresAt = new Date(Date.now() + 3_600_000)
  const nowSeconds = Math.floor(Date.now() / 1000)
  const open = await policy.checkAvailability(nameHash, nowSeconds)
  if (
    open.status !== "available" ||
    !(await policy.mintDrawnGrant(
      sha(grantToken),
      nameHash,
      expiresAt,
      nowSeconds,
      "earned",
      nullifierBytes(earnedBy),
    ))
  ) {
    throw new HttpError(409, "this name is not available")
  }
  return { grantToken, expiresAt: Math.floor(expiresAt.getTime() / 1000) }
}

function buildGrantApp(): Express {
  const app = express()
  app.use(express.json({ limit: "200kb" }))
  app.use(
    "/domain",
    createPastUserRouter(
      { testMode: false, verifiers: [new BootstrapKeyCredential()] },
      disabledLimiters().pastUser,
      {
        root,
        store,
        mintGrant,
        revokeGrant: (nameHash, n) => policy.revokeEarnedGrant(nameHash, nullifierBytes(n)),
        assertGrantable: async (nameHash) => {
          const open = await policy.checkAvailability(nameHash, Math.floor(Date.now() / 1000))
          if (open.status !== "available") throw new HttpError(409, "this name is not available")
        },
      },
    ),
  )
  return app
}

/** No signature and no key: the proof is the whole credential, its `owner` unused. */
async function grant(base: string, nameHash: Hex) {
  const res = await fetch(`${base}/domain/eligibility/grant`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ proof: fixture.proof, publicInputs: fixture.publicInputs, nameHash }),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

describe("POST /domain/eligibility/grant", () => {
  const clear = async () => {
    await pool.query("TRUNCATE eligibility_claims, entitlements, name_grants, name_reservations")
    // Other files blocklist this same name and leave it, and the order files run in is not fixed.
    await pool.query("DELETE FROM name_blocklist WHERE name_hash = $1", [
      Buffer.from(NAME.slice(2), "hex"),
    ])
  }
  beforeEach(clear)
  // Other files share the database and expect no grants of ours.
  afterAll(clear)

  it("spends the proof once for an earned grant on the chosen tag, entitling no one", async () => {
    await withServer(buildGrantApp(), async (base) => {
      const first = await grant(base, NAME)
      expect(first.status).toBe(200)
      expect(await policy.entitlementFor(bootstrap.address)).toBeUndefined()
      expect(
        await policy.claimNameGrant(sha(String(first.json.grantToken)), NAME, "bootstrap-key:x"),
      ).toBe("earned")
      // No key names the claimant, so the same proof cannot mint a second grant.
      expect(await grant(base, `0x${"cd".repeat(32)}` as Hex)).toEqual({
        status: 409,
        json: { error: "past_user_claimed" },
      })
    })
  }, 60_000)

  it("re-issues the grant for the same tag when the reply was lost, voiding the first", async () => {
    await withServer(buildGrantApp(), async (base) => {
      const first = await grant(base, NAME)
      const again = await grant(base, NAME)
      expect(again.status).toBe(200)
      expect(again.json.grantToken).not.toBe(first.json.grantToken)
      const bind = (token: unknown) =>
        policy.claimNameGrant(sha(String(token)), NAME, "bootstrap-key:x")
      expect(await bind(first.json.grantToken)).toBeUndefined()
      expect(await bind(again.json.grantToken)).toBe("earned")
      // Spent on the name, the grant is not re-issued.
      expect((await grant(base, NAME)).status).toBe(409)
    })
  }, 60_000)

  it("does not let a lapsed proof take another proof's grant on the same tag", async () => {
    await withServer(buildGrantApp(), async (base) => {
      expect((await grant(base, NAME)).status).toBe(200)
      // The grant expires unspent and the sweep deletes it; another proof then earns the name.
      await pool.query("UPDATE name_grants SET expires_at = now() - interval '1 second'")
      expect(await policy.deleteExpiredDrawnGrants()).toBe(1)
      const other = await mintGrant(NAME, BigInt(nullifier) + 1n)
      expect((await grant(base, NAME)).status).toBe(409)
      expect(await policy.claimNameGrant(sha(other.grantToken), NAME, "bootstrap-key:y")).toBe(
        "earned",
      )
    })
  }, 60_000)

  it("refuses a tag that is not free before spending the proof, which then earns another", async () => {
    await mintGrant(NAME, BigInt(nullifier))
    await withServer(buildGrantApp(), async (base) => {
      expect((await grant(base, NAME)).status).toBe(409)
      expect((await grant(base, `0x${"cd".repeat(32)}` as Hex)).status).toBe(200)
    })
  }, 60_000)
})
