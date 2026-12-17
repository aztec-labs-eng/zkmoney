import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { hexToBytes, type Hex } from "viem"

interface SealedLink {
  iv: Buffer
  ciphertext: Buffer
  auth_tag: Buffer
}

/** Deletes every past-user link, assigned or not; returns how many were deleted. It needs no key. */
export async function deletePastUserLinks(pool: Pool): Promise<number> {
  return (await pool.query("DELETE FROM past_user_links")).rowCount ?? 0
}

/**
 * The paylinks offered to past zk.money users. Each URL is stored AES-256-GCM encrypted under
 * `key`, with a random IV per row, and a link goes to at most one old wallet address.
 */
export class PgPastUserLinkStore {
  constructor(private readonly pool: Pool, private readonly key: Buffer) {}

  /** Stores the links not stored yet, one per fragment; returns how many were new. */
  async importLinks(urls: readonly string[]): Promise<number> {
    const rows = urls.map((url) => ({
      fragmentHash: createHash("sha256").update(new URL(url).hash.slice(1)).digest(),
      ...this.seal(url),
    }))
    const result = await this.pool.query(
      `INSERT INTO past_user_links (fragment_hash, iv, ciphertext, auth_tag)
       SELECT * FROM unnest($1::bytea[], $2::bytea[], $3::bytea[], $4::bytea[])
       ON CONFLICT (fragment_hash) DO NOTHING`,
      [
        rows.map((r) => r.fragmentHash),
        rows.map((r) => r.iv),
        rows.map((r) => r.ciphertext),
        rows.map((r) => r.auth_tag),
      ],
    )
    return result.rowCount ?? 0
  }

  /** How many links are stored, and how many of them no address holds. */
  async counts(): Promise<{ remaining: number; total: number }> {
    const { rows } = await this.pool.query<{ remaining: number; total: number }>(
      `SELECT count(*) FILTER (WHERE address IS NULL)::int AS remaining,
              count(*)::int AS total
       FROM past_user_links`,
    )
    return rows[0]!
  }

  /**
   * Return the link the address holds. A new assignment commits with its viewer window.
   * An empty supply or a refused window leaves the address without a link.
   */
  async assign(
    address: Hex,
    claimViewer?: (client: PoolClient) => Promise<boolean>,
  ): Promise<string | undefined> {
    const held = Buffer.from(hexToBytes(address))
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `past_user_links:${held.toString("hex")}`,
      ])
      const own = await client.query<SealedLink>(
        `SELECT iv, ciphertext, auth_tag FROM past_user_links WHERE address = $1`,
        [held],
      )
      const { rows } = own.rows[0]
        ? own
        : await client.query<SealedLink>(
            `UPDATE past_user_links SET address = $1
             WHERE id = (SELECT id FROM past_user_links WHERE address IS NULL
                         ORDER BY random() LIMIT 1 FOR UPDATE SKIP LOCKED)
             RETURNING iv, ciphertext, auth_tag`,
            [held],
          )
      if (!own.rows[0] && rows[0] && claimViewer && !(await claimViewer(client))) {
        await client.query("ROLLBACK")
        return undefined
      }
      await client.query("COMMIT")
      return rows[0] && this.open(rows[0])
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  private seal(url: string): SealedLink {
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", this.key, iv)
    const ciphertext = Buffer.concat([cipher.update(url, "utf8"), cipher.final()])
    return { iv, ciphertext, auth_tag: cipher.getAuthTag() }
  }

  private open({ iv, ciphertext, auth_tag }: SealedLink): string {
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv)
    decipher.setAuthTag(auth_tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8")
  }
}
