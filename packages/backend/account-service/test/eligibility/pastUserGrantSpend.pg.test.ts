/**
 * POST /domain/eligibility/grant when the grant cannot be minted, wired as app.ts wires it: the real
 * router, claim store, name policy store and DomainService, the real bb.js verifier over the
 * fixture proof. Only the L1 registry read is a stub, plus a pool-acquire fault.
 */
import { createHash, randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import express, { type Express } from "express"
import type { Pool, PoolClient } from "pg"
import type { Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { createPool } from "../../src/db/pool.js"
import { PgEligibilityClaimStore } from "../../src/eligibility/PgEligibilityClaimStore.js"
import { PAST_USER_PREIMAGE, createPastUserRouter } from "../../src/eligibility/router.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../../src/gating/bootstrapKeyCredential.js"
import { DomainService } from "../../src/services/domain/domain_service.js"
import { PgNamePolicyStore } from "../../src/stores/PgNamePolicyStore.js"
import { disabledLimiters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../fixtures/eligibility.json"), "utf-8"),
) as { proof: Hex; publicInputs: Hex[] }
const [root, , , nullifier] = fixture.publicInputs as [Hex, Hex, Hex, Hex]
/** The key the fixture proof's `owner` names, for the signed claim route. */
const bootstrap = privateKeyToAccount(`0x${"42".repeat(32)}` as Hex)
const NAME = `0x${"a1".repeat(32)}` as Hex
const OTHER = `0x${"c1".repeat(32)}` as Hex
const nowS = () => Math.floor(Date.now() / 1000)
const sha = (t: string) => createHash("sha256").update(t, "utf8").digest()
const HOLD = 604_800

const pool = createPool()
let failNextConnect = false
/** The policy store's pool, which can refuse its next connection as a pool-acquire timeout does. */
const policyPool = new Proxy(pool, {
  get(target, prop, receiver) {
    if (prop === "connect") {
      return async (): Promise<PoolClient> => {
        if (failNextConnect) {
          failNextConnect = false
          throw new Error("timeout exceeded when trying to connect")
        }
        return target.connect()
      }
    }
    const value = Reflect.get(target, prop, receiver)
    return typeof value === "function" ? value.bind(target) : value
  },
}) as Pool
const policy = new PgNamePolicyStore(policyPool)
const store = new PgEligibilityClaimStore(pool)
let registryReads = 0
let registryRead: (nameHash: Hex) => Promise<boolean> = async () => false
const service = new DomainService(
  {} as never,
  {} as never,
  {} as never,
  policy,
  async () => nowS(),
  undefined,
  undefined,
  (nameHash) => {
    registryReads++
    return registryRead(nameHash)
  },
)

function buildApp(): Express {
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
        listed: async () => false,
        mintGrant: (nameHash, n, spend) => service.mintEarnedGrant(nameHash, n, spend),
        assertGrantable: (nameHash) => service.assertGrantable(nameHash),
        reissueGrant: (nameHash, n) => service.reissueEarnedGrant(nameHash, n),
        holdsGrant: (nameHash, n) => service.holdsEarnedGrant(nameHash, n),
      },
    ),
  )
  return app
}

async function post(base: string, path: string, body: object, headers: object = {}) {
  const res = await fetch(`${base}/domain/eligibility/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

const grant = (base: string, nameHash: Hex) =>
  post(base, "grant", { proof: fixture.proof, publicInputs: fixture.publicInputs, nameHash })

async function claim(base: string) {
  const preimage = PAST_USER_PREIMAGE(fixture.publicInputs[3]!, fixture.publicInputs[2]!)
  const hash = createHash("sha256").update(preimage, "utf-8").digest()
  return post(
    base,
    "claim",
    {
      keyId: bootstrap.address.toLowerCase(),
      proof: fixture.proof,
      publicInputs: fixture.publicInputs,
    },
    { [BOOTSTRAP_SIGNATURE_HEADER]: await bootstrap.sign({ hash: `0x${hash.toString("hex")}` }) },
  )
}

const spentOn = () => store.subjectOf(1, BigInt(nullifier))
const binds = (token: unknown) => policy.claimNameGrant(sha(String(token)), NAME, "bootstrap-key:x")

/** A refused or failed grant leaves the proof unspent, so it still earns a grant on another tag. */
async function expectProofKept(base: string) {
  expect(await spentOn()).toBeUndefined()
  registryRead = async () => false
  expect((await grant(base, OTHER)).status).toBe(200)
  expect(await spentOn()).toBe(OTHER)
}

afterAll(async () => {
  await pool.end()
})

describe("POST /domain/eligibility/grant: a mint that fails spends nothing", () => {
  const clear = async () => {
    registryReads = 0
    registryRead = async () => false
    failNextConnect = false
    await pool.query("TRUNCATE eligibility_claims, entitlements, name_grants, name_reservations")
    await pool.query("DELETE FROM name_blocklist WHERE name_hash = ANY($1)", [
      [NAME, OTHER].map((h) => Buffer.from(h.slice(2), "hex")),
    ])
  }
  beforeEach(clear)
  afterAll(clear)

  it("keeps the proof when an earlier user's bound and lapsed grant holds the tag", async () => {
    const earlier = randomBytes(24).toString("base64url")
    await policy.mintDrawnGrant(sha(earlier), NAME, new Date(Date.now() + 86_400_000), nowS())
    expect(await policy.claimNameGrant(sha(earlier), NAME, "bootstrap-key:earlier")).toBe("drawn")
    await policy.checkAndReserve(NAME, "bootstrap-key:earlier", BigInt(nowS() + HOLD), nowS())
    // The draw's day and the 7-day hold lapse with no registration.
    await pool.query("UPDATE name_grants SET expires_at = now() - interval '1 second'")
    await pool.query("UPDATE name_reservations SET deadline = $1", [nowS() - 1])
    expect((await service.checkAvailability(NAME)).status).toBe("available")
    await withServer(buildApp(), async (base) => {
      expect(await grant(base, NAME)).toEqual({
        status: 409,
        json: { error: "this name is not available", reason: "name_reserved" },
      })
      await expectProofKept(base)
    })
  }, 60_000)

  it.each([
    {
      when: "the registry read after the pre-check fails",
      status: 503,
      arrange: () => {
        registryRead = async () => {
          if (registryReads === 2) throw new Error("L1 RPC timeout")
          return false
        }
      },
    },
    {
      when: "the mint cannot get a connection",
      status: 503,
      arrange: () => {
        registryRead = async () => {
          if (registryReads === 2) failNextConnect = true
          return false
        }
      },
    },
    {
      when: "another key reserves the tag between the pre-check and the mint",
      status: 409,
      arrange: () => {
        registryRead = async (nameHash) => {
          if (registryReads === 1) {
            await policy.checkAndReserve(
              nameHash,
              "bootstrap-key:rival",
              BigInt(nowS() + HOLD),
              nowS(),
            )
          }
          return false
        }
      },
    },
  ])(
    "keeps the proof when $when",
    async ({ status, arrange }) => {
      arrange()
      await withServer(buildApp(), async (base) => {
        expect((await grant(base, NAME)).status).toBe(status)
        await expectProofKept(base)
      })
    },
    60_000,
  )

  it("keeps the first grant when a lost reply's re-issue fails", async () => {
    await withServer(buildApp(), async (base) => {
      const first = await grant(base, NAME)
      expect(first.status).toBe(200)
      registryRead = async () => {
        throw new Error("L1 RPC timeout")
      }
      expect((await grant(base, NAME)).status).toBe(503)
      expect(await binds(first.json.grantToken)).toBe("earned")
    })
  }, 60_000)

  it("refuses a proof that earned a grant on another tag and on the signed claim route", async () => {
    await withServer(buildApp(), async (base) => {
      expect((await grant(base, NAME)).status).toBe(200)
      for (const refused of [await grant(base, OTHER), await claim(base)]) {
        expect(refused).toEqual({ status: 409, json: { error: "past_user_claimed" } })
      }
      expect(await spentOn()).toBe(NAME)
    })
  }, 60_000)
})
