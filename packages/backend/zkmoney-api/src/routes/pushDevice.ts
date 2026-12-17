import { createHash } from "node:crypto"
import { Router, type Request, type Response } from "express"
import rateLimit from "express-rate-limit"
import type { Pool } from "pg"
import { z } from "zod"

import { verifyAssertion, verifyAttestation } from "../appAttest/appAttest.js"
import { ipKey } from "./events.js"

export interface PushDeviceOptions {
  /** `<team ID>.<bundle ID>`. Unset turns push off. */
  appId?: string
  acceptDevelopment: boolean
  /** The most rows push_devices may hold. */
  cap: number
  rootCaPem?: string
}

// 32 to 100 bytes of lowercase hex.
const Token = z.string().regex(/^(?:[0-9a-f]{2}){32,100}$/)
const PutBody = z.object({
  token: Token,
  keyId: z.string(),
  assertion: z.string(),
  attestation: z.string().optional(),
})

const sha256 = (s: string) => createHash("sha256").update(s).digest()

/** CloudFront sets this from the TCP peer, so a caller cannot forge it, unlike x-obsidion-viewer-ip. */
function viewerAddressKey(req: Request): string {
  const address = req.header("cloudfront-viewer-address")
  return ipKey(address ? address.slice(0, address.lastIndexOf(":")) : req.ip || "unknown")
}

/**
 * Stores the APNs token of an attested iOS install, one row per App Attest key. The assertion signs
 * the token, so nobody can swap it, and its counter must rise, so nobody can replay it. Refusals
 * carry no reason.
 */
export function createPushDeviceRouter(pool: Pool, opts: PushDeviceOptions): Router {
  const { appId, acceptDevelopment, cap, rootCaPem } = opts

  async function put(req: Request, res: Response): Promise<void> {
    const body = PutBody.safeParse(req.body)
    if (!body.success) return void res.sendStatus(400)
    if (!appId) return void res.sendStatus(503)
    const { token, keyId, assertion, attestation } = body.data

    const known: { key: string; environment: string; attest_counter: string } | undefined = (
      await pool.query(
        `SELECT encode(attest_key, 'hex') AS key, environment, attest_counter
         FROM push_devices WHERE attest_key_id = $1`,
        [keyId],
      )
    ).rows[0]
    let publicKey: string
    let environment: string
    let counter: number
    try {
      if (known) {
        // A tier that stopped accepting development refuses the installs it stored under it.
        if (known.environment === "sandbox" && !acceptDevelopment) return void res.sendStatus(401)
        ;({ key: publicKey, environment } = known)
      } else {
        if (!attestation) return void res.sendStatus(401)
        const attested = verifyAttestation(
          attestation,
          keyId,
          sha256(`zk.money push-device attest v1\n${keyId}`),
          { appId, acceptDevelopment, rootCaPem },
        )
        publicKey = attested.publicKey
        // App Attest's environment stands for APNs's only while the app leaves
        // com.apple.developer.devicecheck.appattest-environment at its default.
        environment = attested.environment === "development" ? "sandbox" : "production"
      }
      counter = verifyAssertion(assertion, publicKey, sha256(`zk.money push-device v1\n${token}`), {
        appId,
      })
    } catch {
      return void res.sendStatus(401)
    }
    if (counter <= Number(known?.attest_counter ?? 0)) return void res.sendStatus(401)

    // The WHERE clauses recheck the counter and the cap inside the transaction, so a concurrent
    // request cannot slip past them; zero rows changed refuses and rolls back.
    const client = await pool.connect()
    try {
      await client.query("BEGIN")
      await client.query("DELETE FROM push_devices WHERE token = $1 AND attest_key_id <> $2", [
        token,
        keyId,
      ])
      const { rowCount } = known
        ? await client.query(
            `UPDATE push_devices SET token = $1, revision = nextval('push_devices_revision_seq'), attest_counter = $3
             WHERE attest_key_id = $2 AND attest_counter < $3`,
            [token, keyId, counter],
          )
        : await client.query(
            `INSERT INTO push_devices (token, environment, attest_key_id, attest_key, attest_counter)
             SELECT $1, $2, $3, decode($4, 'hex'), $5
             WHERE (SELECT count(*) FROM push_devices) < $6
             ON CONFLICT DO NOTHING`,
            [token, environment, keyId, publicKey, counter, cap],
          )
      // A refusal must not keep the DELETE of another install's row.
      await client.query(rowCount ? "COMMIT" : "ROLLBACK")
      res.sendStatus(rowCount ? 204 : known ? 401 : 503)
    } catch (err) {
      await client.query("ROLLBACK")
      throw err
    } finally {
      client.release()
    }
  }

  async function remove(req: Request, res: Response): Promise<void> {
    const token = Token.safeParse(req.body?.token)
    if (token.success) await pool.query("DELETE FROM push_devices WHERE token = $1", [token.data])
    res.sendStatus(204)
  }

  const guarded = (handler: typeof put) => (req: Request, res: Response) =>
    handler(req, res).catch((err) => {
      // pg error code only: the message may embed connection strings.
      console.error("[push-device] failed:", (err as { code?: string }).code ?? "unknown")
      res.sendStatus(500)
    })

  return Router()
    .use(
      // Per address first, so requests it refuses never count against the shared budget.
      rateLimit({
        windowMs: 60_000,
        max: 30,
        standardHeaders: true,
        legacyHeaders: false,
        keyGenerator: viewerAddressKey,
      }),
      rateLimit({
        windowMs: 60_000,
        max: 10_000,
        legacyHeaders: false,
        keyGenerator: () => "global",
      }),
    )
    .put("/", guarded(put))
    .delete("/", guarded(remove))
}
