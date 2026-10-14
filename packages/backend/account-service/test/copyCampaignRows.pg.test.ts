import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { resolve } from "node:path"
import express from "express"
import pg from "pg"
import { beforeAll, afterAll, expect, it, vi } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex } from "viem"
import { predictAccountAddressLocally } from "@oxide/l1-contracts"

import { createPool } from "../src/db/pool.js"
import { PgEligibilityClaimStore } from "../src/eligibility/PgEligibilityClaimStore.js"
import { PgInviteStore } from "../src/invites/PgInviteStore.js"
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
import { TEST_PEPPER } from "./harness/config.js"
import { disabledLimiters } from "./harness/limiters.js"
import { withServer } from "./harness/withServer.js"

const CAMPAIGN_MIGRATIONS = resolve(__dirname, "../../../launch-campaign-web/migrations/postgres")
const inviter = privateKeyToAccount(`0x${"42".repeat(32)}` as Hex)
const INVITER = inviter.address.toLowerCase()
const [FRIEND, PAST] = [`0x${"f1".repeat(20)}`, `0x${"a5".repeat(20)}`]
const [N1, N2] = [`0x${"01".repeat(32)}`, `0x${"02".repeat(32)}`]
const FACTORY = `0x${"22".repeat(20)}` as Address

const pool = createPool()
const hasher = new IdentityHasher(TEST_PEPPER)
const campaignUrl = process.env.DATABASE_URL!.replace(/\/[^/]+$/, "/campaign_copy")
const campaign = new pg.Pool({ connectionString: campaignUrl })

function copy(...args: string[]): Record<string, Record<string, number>> {
  const out = execFileSync("pnpm", ["--silent", "db:copy:campaign", "--", ...args], {
    cwd: resolve(__dirname, ".."),
    env: {
      ...process.env,
      CAMPAIGN_DATABASE_URL: campaignUrl,
      ACCOUNT_RATE_LIMIT_PEPPER: TEST_PEPPER,
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  })
  return JSON.parse(out)
}

beforeAll(async () => {
  await pool.query("DROP DATABASE IF EXISTS campaign_copy")
  await pool.query("CREATE DATABASE campaign_copy")
  for (const file of readdirSync(CAMPAIGN_MIGRATIONS).sort()) {
    await campaign.query(readFileSync(resolve(CAMPAIGN_MIGRATIONS, file), "utf8"))
  }
  await campaign.query(`
    INSERT INTO "user" (id, name, sign_in_identifier, email_verified) VALUES
      ('u1', 'inviter', 'u1', true), ('u2', 'friend', 'u2', true),
      ('u3', 'past', 'u3', true), ('u4', 'addressless', 'u4', true);
    INSERT INTO "walletAddress" (id, user_id, address, chain_id, is_primary, created_at) VALUES
      ('w0', 'u1', '0x${"99".repeat(20)}', 1, false, '2026-01-01'),
      ('w1', 'u1', '${inviter.address}', 1, true, '2026-02-01'),
      ('w2', 'u2', '${FRIEND}', 1, true, '2026-02-01'),
      ('w3', 'u3', '${PAST}', 1, true, '2026-02-01');
    INSERT INTO invite_link (id, code, user_id, source_type, created_at) VALUES
      ('l1', 'bcdfghj', 'u1', 'general-invite', '2026-02-02'),
      ('l2', 'kmnpqrs', 'u1', 'share-tag-on-x', '2026-02-01');
    INSERT INTO invite_referral (id, invite_link_id, inviter_user_id, invited_user_id, created_at, reserved_at)
      VALUES ('r1', 'l2', 'u1', 'u2', '2026-02-03', '2026-02-04');
    INSERT INTO eligibility_claim (id, user_id, category, nullifier, merkle_root, proof) VALUES
      ('c1', 'u3', 1, '${N1}', '0x01', '0x'), ('c2', 'u4', 1, '${N2}', '0x01', '0x');
  `)
  await pool.query(
    "TRUNCATE eligibility_claims, invite_codes, referrals, entitlements, terms_grants, domain_claims, name_reservations",
  )
})

afterAll(async () => {
  await campaign.end()
  await pool.query("DROP DATABASE campaign_copy")
  await pool.end()
})

const KEYED = {
  eligibility_claim: { keyed: 1, unkeyed: 1 },
  invite_link: { keyed: 2, unkeyed: 0, aliases: 1 },
  invite_referral: { keyed: 1, unkeyed: 0 },
  entitlements: { keyed: 2, unkeyed: 1 },
}
const written = (n: number[]) =>
  Object.fromEntries(
    Object.entries(KEYED).map(([table, counts], i) => [table, { ...counts, written: n[i] }]),
  )

it("counts the rows it can key without writing any", async () => {
  expect(copy()).toEqual(KEYED)
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM eligibility_claims")
  expect(rows[0].n).toBe(0)
})

it("copies each row once", async () => {
  expect(copy("--write")).toEqual(written([2, 2, 1, 2]))
  expect(copy("--write")).toEqual(written([0, 0, 0, 0]))
  expect(
    (await pool.query("SELECT code, subject, canonical FROM invite_codes ORDER BY code")).rows,
  ).toEqual([
    { code: "bcdfghj", subject: INVITER, canonical: true },
    { code: "kmnpqrs", subject: INVITER, canonical: false },
  ])
  expect((await pool.query("SELECT subject, camp FROM entitlements ORDER BY camp")).rows).toEqual([
    { subject: INVITER, camp: "invites" },
    { subject: PAST, camp: "zkmoney" },
  ])
})

it("takes each copied row to its terminal state", async () => {
  const claims = new PgEligibilityClaimStore(pool)
  const stranger = `0x${"5e".repeat(20)}`
  await expect(
    claims.claim({ category: 1, nullifier: BigInt(N2), subject: stranger, merkleRoot: "0x01" }),
  ).rejects.toMatchObject({ status: 409 })
  expect(
    await claims.claim({ category: 1, nullifier: BigInt(N1), subject: PAST, merkleRoot: "0x01" }),
  ).toBe("repeat")

  const invites = new PgInviteStore(pool, hasher)
  expect(await invites.attribute(FRIEND, "bcdfghj")).toBe(false)
  expect(await invites.attribute(stranger, "bcdfghj")).toBe(true)
  expect(await invites.credit(stranger)).toBe(true)
  expect(await invites.statusFor(INVITER)).toEqual({ pending: 0, credited: 2 })
  // The campaign's other link, shared on X, still names its inviter.
  expect(await invites.attribute(`0x${"5f".repeat(20)}`, "kmnpqrs")).toBe(true)
  expect(await invites.statusFor(INVITER)).toEqual({ pending: 1, credited: 2 })

  expect((await sign()).terms).toMatchObject({ reduced: true, fee: "500", minDeposit: "4400" })
})

async function sign(): Promise<{ terms?: unknown }> {
  const userAddress = predictAccountAddressLocally(FACTORY, inviter.address)
  const nameHash = `0x${"ab".repeat(32)}` as Hex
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
    createDomainRouter(
      service,
      { testMode: false, verifiers: [new BootstrapKeyCredential()] },
      disabledLimiters(),
    ),
  )
  const preimage = createHash("sha256").update(DOMAIN_SIGN_PREIMAGE(nameHash, userAddress)).digest()
  const signature = await inviter.sign({ hash: `0x${preimage.toString("hex")}` })
  let body: { terms?: unknown } = {}
  await withServer(app, async (base) => {
    const res = await fetch(`${base}/domain/sign`, {
      method: "POST",
      headers: { "content-type": "application/json", [BOOTSTRAP_SIGNATURE_HEADER]: signature },
      body: JSON.stringify({ keyId: INVITER, nameHash, userAddress }),
    })
    expect(res.status).toBe(200)
    body = await res.json()
  })
  return body
}
