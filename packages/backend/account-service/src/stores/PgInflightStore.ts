/**
 * PgInflightStore — the durable journal of in-flight bundler-EOA transactions
 * (Phase B, plan §U7). Every deploy / bundle / nonce-cancel the registration
 * driver submits is journaled BEFORE broadcast (write-order: sign → journal the
 * send record → broadcast), so a crash between sign and send never loses a
 * KMS-nondeterministic tx. The table is also the cross-process work source: any
 * HTTP task journals accepted work, and the lease-holding driver discovers it via
 * `pollOpen`, resuming it on boot via `loadOpen`.
 *
 * Bearer material (`packedOp` and every send record's `rawTx`) is nulled at
 * terminal — a reader with the signed op could resubmit it with an arbitrary
 * gas-refund beneficiary, and a raw tx is rebroadcastable. Tx hashes, `nameHash`,
 * and `userOpHash` are non-secret and retained, so a terminal row stays findable
 * by (account, nameHash) for status and by userOpHash for idempotency, and
 * receipts still match by hash.
 *
 * One row per kind:
 *   - deploy:       account + bootstrap (the `factory.deploy(bootstrap)` input, so
 *                   any task can encode the tx for a row it didn't accept).
 *   - bundle:       account + userOpHash + opNonce (+ nameHash for signups); packedOp
 *                   is the signed op. `opNonce` is the EntryPoint account nonce the op
 *                   spends — distinct from the L1 send nonce (`l1Nonce`).
 *   - nonce_cancel: l1Nonce (account may be NULL for an orphan-nonce cancel).
 *
 * Open rows carry the L1-nonce submission chain in `sendRecords`; a receipt for ANY
 * recorded hash on the nonce resolves the row.
 */

import type { Pool, PoolClient } from "pg"
import type { Address, Hex } from "viem"

export type InflightKind = "deploy" | "bundle" | "nonce_cancel"

export type InflightStatus =
  | "accepted"
  | "waiting_deploy"
  | "submitted"
  | "cancelling"
  | "mined"
  | "expired"
  | "failed"

export const OPEN_STATUSES: readonly InflightStatus[] = [
  "accepted",
  "waiting_deploy",
  "submitted",
  "cancelling",
]

/** One signed L1 send on a row's `l1Nonce` — original, floor-replacement, RBF bump, or cancel. */
export interface SendRecord {
  txHash: Hex
  /** The signed raw tx; nulled at terminal (bearer-grade). */
  rawTx: Hex | null
  maxFeePerGas: string
  maxPriorityFeePerGas: string
  reason: "original" | "replacement" | "bump" | "cancel"
  /** Unix seconds. */
  sentAt: number
}

export interface InflightRow {
  id: number
  kind: InflightKind
  account: Address | null
  bootstrap: Address | null
  userOpHash: Hex | null
  opNonce: bigint | null
  nameHash: Hex | null
  /** The signed op (bundle rows); nulled at terminal. */
  packedOp: Record<string, unknown> | null
  l1Nonce: bigint | null
  driveUntil: number
  status: InflightStatus
  sendRecords: SendRecord[]
}

/** Insert outcome: the new row id, or a conflict against an existing open row / userOpHash. */
export type InsertResult = { kind: "inserted"; id: number } | { kind: "conflict" }

const buf = (h: Hex): Buffer => Buffer.from(h.slice(2), "hex")
const toHex = (b: Buffer | null): Hex | null => (b === null ? null : (`0x${b.toString("hex")}`) as Hex)

function mapRow(r: Record<string, unknown>): InflightRow {
  return {
    id: Number(r.id),
    kind: r.kind as InflightKind,
    account: toHex(r.account as Buffer | null) as Address | null,
    bootstrap: toHex(r.bootstrap as Buffer | null) as Address | null,
    userOpHash: toHex(r.user_op_hash as Buffer | null),
    opNonce: r.op_nonce === null ? null : BigInt(r.op_nonce as string),
    nameHash: toHex(r.name_hash as Buffer | null),
    packedOp: (r.packed_op as Record<string, unknown> | null) ?? null,
    l1Nonce: r.l1_nonce === null ? null : BigInt(r.l1_nonce as string),
    driveUntil: Number(r.drive_until),
    status: r.status as InflightStatus,
    sendRecords: (r.send_records as SendRecord[] | null) ?? [],
  }
}

const SELECT_COLS =
  "id, kind, account, bootstrap, user_op_hash, op_nonce, name_hash, packed_op, l1_nonce, drive_until, status, send_records"

export interface InsertDeployParams {
  account: Address
  bootstrap: Address
  driveUntil: number
}

export interface InsertBundleParams {
  account: Address
  userOpHash: Hex
  opNonce: bigint
  packedOp: Record<string, unknown>
  driveUntil: number
}

export class PgInflightStore {
  constructor(private readonly pool: Pool) {}

  /**
   * Journal a deploy row (status `accepted`). Conflicts (returns `conflict`) if an
   * open deploy for this account already exists — a double-tapped deploy dedupes to it.
   */
  async insertDeploy(p: InsertDeployParams): Promise<InsertResult> {
    return this.insert(
      `INSERT INTO inflight_ops (kind, account, bootstrap, drive_until, status)
         VALUES ('deploy', $1, $2, $3, 'accepted')
       ON CONFLICT DO NOTHING RETURNING id`,
      [buf(p.account), buf(p.bootstrap), String(p.driveUntil)],
    )
  }

  /**
   * Journal a signup bundle (status `accepted`); `nameHash` is the status-lookup key and is
   * required. Conflicts if the same `userOpHash` is already journaled OR an open bundle for the
   * same `(account, opNonce)` exists (the EntryPoint-nonce fanout guard).
   */
  async insertSignupBundle(p: InsertBundleParams & { nameHash: Hex }): Promise<InsertResult> {
    if (!p.nameHash) throw new Error("signup bundle requires a nameHash")
    return this.insertBundleRow(p, p.nameHash)
  }

  /**
   * Journal an UPDATE bundle (e.g. `updateUserL2Address`) — no name claim, so `nameHash` is NULL.
   * Same fanout/idempotency conflict rules as a signup bundle.
   */
  async insertUpdateBundle(p: InsertBundleParams): Promise<InsertResult> {
    return this.insertBundleRow(p, null)
  }

  private async insertBundleRow(p: InsertBundleParams, nameHash: Hex | null): Promise<InsertResult> {
    return this.insert(
      `INSERT INTO inflight_ops (kind, account, user_op_hash, op_nonce, name_hash, packed_op, drive_until, status)
         VALUES ('bundle', $1, $2, $3, $4, $5, $6, 'accepted')
       ON CONFLICT DO NOTHING RETURNING id`,
      [
        buf(p.account),
        buf(p.userOpHash),
        String(p.opNonce),
        nameHash ? buf(nameHash) : null,
        JSON.stringify(p.packedOp),
        String(p.driveUntil),
      ],
    )
  }

  /**
   * Journal an orphan-nonce cancel (status `accepted`). `account` is optional — a
   * rolling-deploy leftover or a manual EOA tx has a pending L1 nonce but no work row.
   * Conflicts if an open cancel for this `l1Nonce` already exists.
   */
  async insertNonceCancel(p: { l1Nonce: bigint; account?: Address; driveUntil: number }): Promise<InsertResult> {
    return this.insert(
      `INSERT INTO inflight_ops (kind, account, l1_nonce, drive_until, status)
         VALUES ('nonce_cancel', $1, $2, $3, 'accepted')
       ON CONFLICT DO NOTHING RETURNING id`,
      [p.account ? buf(p.account) : null, String(p.l1Nonce), String(p.driveUntil)],
    )
  }

  private async insert(sql: string, params: unknown[]): Promise<InsertResult> {
    const res = await this.pool.query(sql, params)
    if (res.rowCount === 0) return { kind: "conflict" }
    return { kind: "inserted", id: Number(res.rows[0].id) }
  }

  /**
   * Append a signed send record and (optionally) advance status + pin the L1 nonce, in
   * one guarded write. Guarded on `expectedStatus` so a stale caller (a superseded driver
   * tick, a lost lease) writes 0 rows. This is the "journal the send record" step of the
   * sign → journal → broadcast contract.
   */
  async appendSend(
    id: number,
    p: { expectedStatus: InflightStatus; send: SendRecord; newStatus?: InflightStatus; l1Nonce?: bigint },
  ): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE inflight_ops SET
         send_records = send_records || $2::jsonb,
         status       = COALESCE($3, status),
         l1_nonce     = COALESCE($4, l1_nonce),
         updated_at   = now()
       WHERE id = $1 AND status = $5`,
      [id, JSON.stringify(p.send), p.newStatus ?? null, p.l1Nonce === undefined ? null : String(p.l1Nonce), p.expectedStatus],
    )
    return (res.rowCount ?? 0) > 0
  }

  /**
   * Expected-status-guarded status transition (no send record). Returns false if the row
   * is no longer in `from` (superseded), so the caller stops rather than double-driving.
   * `patch.driveUntil` tightens a deploy's window to the earliest dependent bundle deadline.
   */
  async transition(
    id: number,
    p: { from: InflightStatus; to: InflightStatus; patch?: { driveUntil?: number } },
  ): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE inflight_ops SET
         status      = $3,
         drive_until = COALESCE($4, drive_until),
         updated_at  = now()
       WHERE id = $1 AND status = $2`,
      [id, p.from, p.to, p.patch?.driveUntil === undefined ? null : String(p.patch.driveUntil)],
    )
    return (res.rowCount ?? 0) > 0
  }

  /**
   * Close a row to a terminal state, nulling `packedOp` and every send record's `rawTx`
   * (bearer redaction) while retaining tx hashes / fees / nameHash / userOpHash. Guarded
   * on the row still being open, so a double-close writes 0 rows.
   */
  async close(id: number, terminal: "mined" | "expired" | "failed"): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE inflight_ops SET
         status       = $2,
         packed_op    = NULL,
         send_records = COALESCE(
           (SELECT jsonb_agg(jsonb_set(elem, '{rawTx}', 'null'::jsonb)) FROM jsonb_array_elements(send_records) elem),
           '[]'::jsonb
         ),
         updated_at   = now()
       WHERE id = $1 AND status = ANY($3)`,
      [id, terminal, OPEN_STATUSES],
    )
    return (res.rowCount ?? 0) > 0
  }

  /** Every open row — the boot reconciliation source. */
  async loadOpen(): Promise<InflightRow[]> {
    const res = await this.pool.query(
      `SELECT ${SELECT_COLS} FROM inflight_ops WHERE status = ANY($1) ORDER BY id`,
      [OPEN_STATUSES],
    )
    return res.rows.map(mapRow)
  }

  /** Open rows with id greater than `sinceId` — steady-state discovery of work other tasks accepted. */
  async pollOpen(sinceId = 0): Promise<InflightRow[]> {
    const res = await this.pool.query(
      `SELECT ${SELECT_COLS} FROM inflight_ops WHERE status = ANY($1) AND id > $2 ORDER BY id`,
      [OPEN_STATUSES, sinceId],
    )
    return res.rows.map(mapRow)
  }

  /** Idempotency lookup: the row for a signed op's `userOpHash`, open or terminal. */
  async getByUserOpHash(userOpHash: Hex): Promise<InflightRow | null> {
    const res = await this.pool.query(
      `SELECT ${SELECT_COLS} FROM inflight_ops WHERE user_op_hash = $1`,
      [buf(userOpHash)],
    )
    return res.rows[0] ? mapRow(res.rows[0]) : null
  }

  /** The OPEN deploy row for `account`, if any — the dedupe target when `insertDeploy` conflicts. */
  async getOpenDeploy(account: Address): Promise<InflightRow | null> {
    const res = await this.pool.query(
      `SELECT ${SELECT_COLS} FROM inflight_ops
         WHERE kind = 'deploy' AND account = $1 AND status = ANY($2)`,
      [buf(account), OPEN_STATUSES],
    )
    return res.rows[0] ? mapRow(res.rows[0]) : null
  }

  /** Fanout guard: the OPEN bundle row driving `(account, opNonce)`, if any. */
  async getOpenBundle(account: Address, opNonce: bigint): Promise<InflightRow | null> {
    const res = await this.pool.query(
      `SELECT ${SELECT_COLS} FROM inflight_ops
         WHERE kind = 'bundle' AND account = $1 AND op_nonce = $2 AND status = ANY($3)`,
      [buf(account), String(opNonce), OPEN_STATUSES],
    )
    return res.rows[0] ? mapRow(res.rows[0]) : null
  }

  /** Status lookup: the newest bundle row for `(account, nameHash)`, open or terminal. */
  async findByAccountName(account: Address, nameHash: Hex): Promise<InflightRow | null> {
    const res = await this.pool.query(
      `SELECT ${SELECT_COLS} FROM inflight_ops
         WHERE kind = 'bundle' AND account = $1 AND name_hash = $2 ORDER BY id DESC LIMIT 1`,
      [buf(account), buf(nameHash)],
    )
    return res.rows[0] ? mapRow(res.rows[0]) : null
  }

  /** Test/boot helper: fetch one row by id regardless of status. */
  async get(id: number, client: Pool | PoolClient = this.pool): Promise<InflightRow | null> {
    const res = await client.query(`SELECT ${SELECT_COLS} FROM inflight_ops WHERE id = $1`, [id])
    return res.rows[0] ? mapRow(res.rows[0]) : null
  }
}
