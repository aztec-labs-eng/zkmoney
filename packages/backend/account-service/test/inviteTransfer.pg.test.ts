/**
 * POST /domain/invite/transfer on a tag change: the old bootstrap key signs, the new one
 * counter-signs, and the new subject's /domain/sign then quotes the earned schedule.
 */
import { createHash } from "node:crypto"
import express from "express"
import { afterAll, beforeEach, expect, it, vi } from "vitest"
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts"
import type { Hex } from "viem"
import { predictAccountAddressLocally } from "@oxide/l1-contracts"

import { createPool } from "../src/db/pool.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../src/gating/bootstrapKeyCredential.js"
import { PgEligibilityClaimStore } from "../src/eligibility/PgEligibilityClaimStore.js"
import { INVITE_PREIMAGE, createInviteRouter } from "../src/invites/router.js"
import { PgInviteStore } from "../src/invites/PgInviteStore.js"
import { DomainService } from "../src/services/domain/domain_service.js"
import { DOMAIN_SIGN_PREIMAGE, createDomainRouter } from "../src/services/domain/router.js"
import type { OperatorSigner } from "../src/signers/OperatorSigner.js"
import { PgClaimStore } from "../src/stores/PgClaimStore.js"
import { PgNamePolicyStore } from "../src/stores/PgNamePolicyStore.js"
import { IdentityHasher } from "../src/stores/identityHash.js"
import { disabledLimiters } from "./harness/limiters.js"
import { withServer } from "./harness/withServer.js"

const FACTORY = `0x${"44".repeat(20)}` as const
const [old, next, other, friend] = ["51", "52", "53", "54"].map((b) =>
  privateKeyToAccount(`0x${b.repeat(32)}` as Hex),
)
const id = (a: PrivateKeyAccount) => a.address.toLowerCase()

const pool = createPool()
const hasher = new IdentityHasher("test-pepper")
const store = new PgInviteStore(pool, hasher)
const gate = { testMode: false, verifiers: [new BootstrapKeyCredential()] }
const service = new DomainService(
  {
    registry: `0x${"11".repeat(20)}`,
    chainId: 31337n,
    validityWindowSeconds: 3600,
    reservationLeaseSeconds: 120,
    reservationHoldSeconds: 604_800,
    maxClaimAttempts: 5,
    registrationController: `0x${"33".repeat(20)}`,
    accountFactory: FACTORY,
    registrationFee: 1_000n,
    registrationMin: 10_000n,
    registrationSweepFee: 500n,
    earnedFee: 500n,
    earnedMin: 4_400n,
    ticketFee: 500n,
    ticketMin: 0n,
    earnedTagMax: 500,
  },
  { signTypedData: vi.fn(async () => `0x${"cc".repeat(65)}`) } as unknown as OperatorSigner,
  new PgClaimStore(pool, hasher),
  new PgNamePolicyStore(pool),
  undefined,
  undefined,
  undefined,
  async () => false,
)
const app = express().use(express.json())
app.use(
  "/domain",
  createInviteRouter(store, gate, disabledLimiters(), async () => false),
)
app.use("/domain", createDomainRouter(service, gate, disabledLimiters()))

const digest = (preimage: string) =>
  `0x${createHash("sha256").update(preimage).digest("hex")}` as Hex

async function transfer(
  base: string,
  from: PrivateKeyAccount,
  to: PrivateKeyAccount,
  counter: PrivateKeyAccount = to,
) {
  const timestamp = Math.floor(Date.now() / 1000)
  const [keyId, newKeyId] = [id(from), id(to)]
  const res = await fetch(`${base}/domain/invite/transfer`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [BOOTSTRAP_SIGNATURE_HEADER]: await from.sign({
        hash: digest(INVITE_PREIMAGE("TRANSFER", keyId, timestamp, newKeyId)),
      }),
    },
    body: JSON.stringify({
      keyId,
      timestamp,
      newKeyId,
      newSignature: await counter.sign({
        hash: digest(INVITE_PREIMAGE("ACCEPT", newKeyId, timestamp, keyId)),
      }),
    }),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

async function signName(base: string, signer: PrivateKeyAccount, nameByte: string) {
  const nameHash = `0x${nameByte.repeat(32)}` as Hex
  const userAddress = predictAccountAddressLocally(FACTORY, signer.address)
  const res = await fetch(`${base}/domain/sign`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [BOOTSTRAP_SIGNATURE_HEADER]: await signer.sign({
        hash: digest(DOMAIN_SIGN_PREIMAGE(nameHash, userAddress)),
      }),
    },
    body: JSON.stringify({ keyId: id(signer), nameHash, userAddress }),
  })
  expect(res.status).toBe(200)
  return ((await res.json()) as { terms: { reduced: boolean } }).terms
}

/** `old` holds a code with one pending referral, an entitlement and a past-user claim. */
async function seed() {
  const code = await store.codeFor(id(old))
  expect(await store.attribute(id(friend), code)).toBe(true)
  await new PgEligibilityClaimStore(pool).claim({
    category: 1,
    nullifier: 7n,
    subject: id(old),
    merkleRoot: "0x01",
  })
  return code
}

beforeEach(() =>
  pool.query(
    `TRUNCATE invite_codes, referrals, entitlements, eligibility_claims, subject_moves,
              domain_claims, name_reservations, terms_grants, golden_tickets`,
  ),
)
afterAll(() => pool.end())

it("carries the code, referrals, entitlement and past-user claim to the new subject", () =>
  withServer(app, async (base) => {
    const code = await seed()
    expect(await transfer(base, old, next)).toEqual({ status: 200, json: { status: "created" } })

    expect(await store.codeFor(id(next))).toBe(code)
    expect(await store.statusFor(id(next))).toEqual({ pending: 1, credited: 0 })
    expect(await store.credit(id(friend))).toBe(true)
    const owners = await pool.query("SELECT subject FROM entitlements")
    expect(owners.rows).toEqual([{ subject: id(next) }])
    const claims = new PgEligibilityClaimStore(pool)
    expect(await claims.subjectOf(1, 7n)).toBe(id(next))

    // The earned schedule is priced once, for the new subject only.
    expect(await signName(base, next, "ab")).toMatchObject({ reduced: true, fee: "500" })
    await pool.query(`INSERT INTO entitlements (subject, camp) VALUES ($1, 'zkmoney')`, [id(old)])
    expect(await signName(base, old, "cd")).toMatchObject({ reduced: false, fee: "1000" })
  }))

it("answers a replay as a repeat and changes nothing", () =>
  withServer(app, async (base) => {
    await seed()
    expect((await transfer(base, old, next)).json).toEqual({ status: "created" })
    const before = await pool.query("SELECT * FROM subject_moves")
    expect(await transfer(base, old, next)).toEqual({ status: 200, json: { status: "repeat" } })
    expect((await pool.query("SELECT * FROM subject_moves")).rows).toEqual(before.rows)
  }))

it("refuses a subject that already moved, and moving onto one", () =>
  withServer(app, async (base) => {
    const code = await seed()
    await transfer(base, old, next)
    expect(await transfer(base, old, other)).toMatchObject({
      status: 409,
      json: { error: "subject_moved" },
    })
    expect(await transfer(base, other, old)).toMatchObject({
      status: 409,
      json: { error: "target_moved" },
    })
    expect(await store.codeFor(id(next))).toBe(code)
    const ts = Math.floor(Date.now() / 1000)
    const res = await fetch(`${base}/domain/invite?keyId=${id(old)}&timestamp=${ts}`, {
      headers: {
        [BOOTSTRAP_SIGNATURE_HEADER]: await old.sign({
          hash: digest(INVITE_PREIMAGE("CODE", id(old), ts)),
        }),
      },
    })
    expect(res.status).toBe(409)
  }))

it("refuses a counter-signature from another key and a self-transfer", () =>
  withServer(app, async (base) => {
    await seed()
    expect((await transfer(base, old, next, other)).status).toBe(401)
    expect((await transfer(base, old, old)).status).toBe(400)
    expect((await pool.query("SELECT 1 FROM subject_moves")).rowCount).toBe(0)
  }))
