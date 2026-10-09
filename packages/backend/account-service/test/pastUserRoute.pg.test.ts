/**
 * POST /domain/eligibility/claim over a real bootstrap-key gate, the real bb.js verifier and a proof the sdk
 * eligibility test produced (ELIGIBILITY_FIXTURE_OUT), bound to the 0x42…42 key.
 */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import express, { type Express } from "express"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import type { Hex } from "viem"

import { createPool } from "../src/db/pool.js"
import { PgEligibilityClaimStore } from "../src/eligibility/PgEligibilityClaimStore.js"
import { PAST_USER_PREIMAGE, createPastUserRouter } from "../src/eligibility/router.js"
import { PgNamePolicyStore } from "../src/stores/PgNamePolicyStore.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../src/gating/bootstrapKeyCredential.js"
import { disabledLimiters } from "./harness/limiters.js"
import { withServer } from "./harness/withServer.js"

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "fixtures/eligibility.json"), "utf-8"),
) as { proof: Hex; publicInputs: Hex[] }
const [root, , , nullifier] = fixture.publicInputs as [Hex, Hex, Hex, Hex]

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

describe("POST /domain/eligibility/claim", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE eligibility_claims, entitlements")
  })
  afterAll(async () => {
    await pool.end()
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
})
