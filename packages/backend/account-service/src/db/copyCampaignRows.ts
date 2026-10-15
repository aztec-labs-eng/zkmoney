/**
 * Copy the campaign's past-user claims, invite links, referrals and unsent entitlements into
 * account-service, keyed on each person's bootstrap address. The campaign database is only read.
 *
 *   CAMPAIGN_DATABASE_URL=... pnpm --silent db:copy:campaign
 *   CAMPAIGN_DATABASE_URL=... DATABASE_URL=... ACCOUNT_RATE_LIMIT_PEPPER=... \
 *     pnpm --silent db:copy:campaign -- --write
 *
 * Prints, per campaign table, the rows it can key to an address and the rows it cannot; with
 * --write, also the rows written. Rows already present are left as they are, so it can run again.
 */

import { parseArgs } from "node:util"
import type { Pool } from "pg"

import { PgEligibilityClaimStore } from "../eligibility/PgEligibilityClaimStore.js"
import { IdentityHasher } from "../stores/identityHash.js"
import { createPool } from "./pool.js"

const FRIENDS_FOR_FREE_TAG = 1
const ZKMONEY_USER_CATEGORY = 1

const SUBJECT = `WITH subject AS (
  SELECT DISTINCT ON (user_id) user_id, lower(address) AS address FROM "walletAddress"
  ORDER BY user_id, is_primary DESC, created_at ASC
)`

async function readCampaign(url: string) {
  const pool = createPool(url)
  const client = await pool.connect()
  try {
    await client.query("BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ")
    await client.query("SET LOCAL statement_timeout = 0")
    const read = async <T>(sql: string, params: unknown[] = []) =>
      (await client.query(`${SUBJECT} ${sql}`, params)).rows as T[]
    const result = {
      claims: await read<{ category: number; nullifier: string; address: string | null }>(
        `SELECT c.category, c.nullifier, s.address FROM eligibility_claim c
         LEFT JOIN subject s ON s.user_id = c.user_id`,
      ),
      links: await read<{ code: string; address: string | null; created_at: Date }>(
        `SELECT l.code, s.address, l.created_at FROM invite_link l
         LEFT JOIN subject s ON s.user_id = l.user_id
         ORDER BY l.source_type = 'general-invite' DESC, l.created_at, l.id`,
      ),
      referrals: await read<{
        inviter: string | null
        invitee: string | null
        created_at: Date
        reserved_at: Date | null
      }>(
        `SELECT inviter.address AS inviter, invitee.address AS invitee, r.created_at, r.reserved_at
         FROM invite_referral r JOIN invite_link l ON l.id = r.invite_link_id
         LEFT JOIN subject inviter ON inviter.user_id = l.user_id
         LEFT JOIN subject invitee ON invitee.user_id = r.invited_user_id`,
      ),
      entitlements: await read<{ address: string | null; camp: string; granted_at: Date | null }>(
        `SELECT s.address, u.tag_earned_at AS granted_at,
                CASE WHEN claimed.user_id IS NULL THEN 'invites' ELSE 'zkmoney' END AS camp
         FROM "user" u LEFT JOIN subject s ON s.user_id = u.id
         LEFT JOIN (SELECT DISTINCT user_id FROM eligibility_claim WHERE category = $1) claimed
           ON claimed.user_id = u.id
         LEFT JOIN (SELECT inviter_user_id, count(*) AS n FROM invite_referral
                    WHERE reserved_at IS NOT NULL GROUP BY inviter_user_id) credited
           ON credited.inviter_user_id = u.id
         WHERE u.entitlement_camp IS NULL AND (claimed.user_id IS NOT NULL OR credited.n >= $2)`,
        [ZKMONEY_USER_CATEGORY, FRIENDS_FOR_FREE_TAG],
      ),
    }
    await client.query("COMMIT")
    return result
  } finally {
    client.release()
    await pool.end()
  }
}

type Campaign = Awaited<ReturnType<typeof readCampaign>>

/**
 * Every link that keys to a person. The campaign gave each person one per source, and all were
 * shared, so all stay valid; the first read (the general one) is the canonical code new links show.
 */
function keyedLinks(links: Campaign["links"]) {
  const seen = new Set<string>()
  return links
    .filter((l): l is typeof l & { address: string } => l.address !== null)
    .map((l) => {
      const canonical = !seen.has(l.address)
      seen.add(l.address)
      return { ...l, canonical }
    })
}

async function write(pool: Pool, campaign: Campaign, hasher: IdentityHasher) {
  const rowCount = async (sql: string, columns: unknown[][]) =>
    (await pool.query(sql, columns)).rowCount ?? 0
  const links = keyedLinks(campaign.links)
  const referrals = campaign.referrals.filter((r) => r.inviter && r.invitee)
  const entitlements = campaign.entitlements.filter((e) => e.address)
  const digest = (subject: string) =>
    hasher.hash("referrals:invited-subject", Buffer.from(subject)).toString("hex")
  return {
    eligibility_claim: await new PgEligibilityClaimStore(pool).importClaims(
      campaign.claims.map((c) => ({
        category: c.category,
        nullifier: BigInt(c.nullifier),
        subject: c.address,
      })),
    ),
    invite_link: await rowCount(
      `INSERT INTO invite_codes (code, subject, canonical, created_at)
       SELECT * FROM unnest($1::text[], $2::text[], $3::boolean[], $4::timestamptz[])
       ON CONFLICT DO NOTHING`,
      [
        links.map((l) => l.code),
        links.map((l) => l.address),
        links.map((l) => l.canonical),
        links.map((l) => l.created_at),
      ],
    ),
    invite_referral: await rowCount(
      `INSERT INTO referrals (invited_subject, code, inviter_subject, attributed_at, credited_at)
       SELECT CASE WHEN r.credited IS NULL THEN r.invitee ELSE r.digest END, c.code, r.inviter,
              CASE WHEN r.credited IS NULL THEN now() ELSE r.attributed END, r.credited
       FROM unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::timestamptz[])
         AS r(invitee, digest, inviter, attributed, credited)
       JOIN invite_codes c ON c.subject = r.inviter AND c.canonical
       WHERE NOT EXISTS (SELECT 1 FROM referrals x WHERE x.invited_subject IN (r.invitee, r.digest))
       ON CONFLICT DO NOTHING`,
      [
        referrals.map((r) => r.invitee),
        referrals.map((r) => digest(r.invitee!)),
        referrals.map((r) => r.inviter),
        referrals.map((r) => r.created_at),
        referrals.map((r) => r.reserved_at),
      ],
    ),
    entitlements: await rowCount(
      `INSERT INTO entitlements (subject, camp, granted_at)
       SELECT s, c, coalesce(g, now()) FROM unnest($1::text[], $2::text[], $3::timestamptz[]) AS e(s, c, g)
       ON CONFLICT DO NOTHING`,
      [
        entitlements.map((e) => e.address),
        entitlements.map((e) => e.camp),
        entitlements.map((e) => e.granted_at),
      ],
    ),
  }
}

function report(campaign: Campaign): Record<string, Record<string, number>> {
  const count = <T>(rows: T[], keyed: (row: T) => boolean) => {
    const n = rows.filter(keyed).length
    return { keyed: n, unkeyed: rows.length - n }
  }
  const links = count(campaign.links, (l) => l.address !== null)
  return {
    eligibility_claim: count(campaign.claims, (c) => c.address !== null),
    invite_link: {
      ...links,
      aliases: keyedLinks(campaign.links).filter((l) => !l.canonical).length,
    },
    invite_referral: count(campaign.referrals, (r) => r.inviter !== null && r.invitee !== null),
    entitlements: count(campaign.entitlements, (e) => e.address !== null),
  }
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2)
  const { values } = parseArgs({
    args: rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs,
    options: { write: { type: "boolean", default: false } },
  })
  const campaignUrl = process.env.CAMPAIGN_DATABASE_URL?.trim()
  if (!campaignUrl) throw new Error("CAMPAIGN_DATABASE_URL is required")
  const pepper = process.env.ACCOUNT_RATE_LIMIT_PEPPER?.trim()
  if (values.write && !process.env.DATABASE_URL?.trim())
    throw new Error("DATABASE_URL is required with --write")
  if (values.write && !pepper) throw new Error("ACCOUNT_RATE_LIMIT_PEPPER is required with --write")

  const campaign = await readCampaign(campaignUrl)
  const counts = report(campaign)
  if (values.write) {
    const pool = createPool()
    try {
      const written = await write(pool, campaign, new IdentityHasher(pepper!))
      for (const [table, n] of Object.entries(written)) counts[table]!.written = n
    } finally {
      await pool.end()
    }
  } else {
    process.stderr.write("dry run: nothing written; pass --write to copy\n")
  }
  process.stdout.write(`${JSON.stringify(counts, null, 2)}\n`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
