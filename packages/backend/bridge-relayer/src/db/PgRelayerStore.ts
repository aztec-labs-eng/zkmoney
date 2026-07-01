/**
 * PgRelayerStore — Postgres-backed implementation of IRelayerStore.
 *
 * Schema (from migration 001_create_jobs_and_registrations.sql):
 *   relayer_jobs       — persisted job queue entries
 *   user_registrations — deposit EOA -> Aztec recipient mappings
 *
 * Design notes:
 * - EOA addresses are stored and looked up as lowercase to guarantee
 *   case-insensitive lookups at the storage boundary.
 * - `params` and `result` columns are JSONB. Because JSON.stringify throws on
 *   native bigint, we use serializeJson/deserializeJson helpers that convert
 *   bigint ↔ string with a tagged wrapper so precision is never lost.
 * - AztecAddress is stored as its hex string representation and reconstructed
 *   on read via AztecAddress.fromStringUnsafe().
 */

import type { Pool } from "pg"
import type { Address } from "viem"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { IRelayerStore } from "./IRelayerStore.js"
import type { UserRegistration } from "../types.js"
import type { Job, JobParams, JobStatus, JobPhase } from "../JobQueue.js"

// ── BigInt-safe JSON serialization ───────────────────────────────────────────

/**
 * Replacer for JSON.stringify: converts bigint values to a tagged string
 * so they survive the JSONB round-trip without precision loss.
 *
 * Stored form:  { "__bigint__": "12345678901234567890" }
 */
function bigintReplacer(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") {
    return { __bigint__: value.toString() }
  }
  return value
}

/**
 * Reviver for JSON.parse: reconstructs bigint values from their tagged form.
 */
function bigintReviver(_key: string, value: unknown): unknown {
  if (
    value !== null &&
    typeof value === "object" &&
    "__bigint__" in (value as Record<string, unknown>)
  ) {
    return BigInt((value as { __bigint__: string }).__bigint__)
  }
  return value
}

/** Serialize a value for JSONB storage (bigint-safe). */
function serializeJson(value: unknown): string {
  return JSON.stringify(value, bigintReplacer)
}

/** Deserialize a value from JSONB storage (restores bigint). */
function deserializeJson<T>(json: string | null | undefined): T | undefined {
  if (json === null || json === undefined) return undefined
  return JSON.parse(json, bigintReviver) as T
}

// ── Row shapes ────────────────────────────────────────────────────────────────

interface JobRow {
  id: string
  type: string
  status: string
  phase: string | null
  params: unknown // pg returns JSONB as a JS object already
  result: unknown | null
  error: string | null
  created_at: Date
  updated_at: Date
}

interface UserRow {
  deposit_eoa: string
  recipient: string
  derivation_index: string // pg returns BIGINT as a string
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Map a raw Postgres row to a Job.
 * `params` and `result` come back from pg as plain JS objects (JSONB is
 * automatically parsed by the `pg` driver). We re-serialise and re-parse them
 * through our bigint reviver to restore any bigint values that were tagged
 * during storage.
 */
function rowToJob(row: JobRow): Job {
  const params = deserializeJson<JobParams>(serializeJson(row.params)) as JobParams
  const result = row.result !== null ? deserializeJson<unknown>(serializeJson(row.result)) : undefined

  return {
    id: row.id,
    type: row.type as Job["type"],
    status: row.status as JobStatus,
    phase: row.phase !== null ? (row.phase as JobPhase) : undefined,
    params,
    result,
    error: row.error ?? undefined,
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
  }
}

/**
 * Map a raw Postgres row to a UserRegistration.
 * `derivation_index` is returned by pg as a string for BIGINT columns.
 */
function rowToUser(row: UserRow): UserRegistration {
  return {
    recipient: AztecAddress.fromStringUnsafe(row.recipient),
    depositEOA: row.deposit_eoa as Address,
    derivationIndex: BigInt(row.derivation_index),
  }
}

// ── Store ─────────────────────────────────────────────────────────────────────

export class PgRelayerStore implements IRelayerStore {
  constructor(private readonly pool: Pool) {}

  // ── User registrations ─────────────────────────────────────────────────────

  async registerUser(user: UserRegistration): Promise<void> {
    const eoaLower = user.depositEOA.toLowerCase()
    const recipientStr = user.recipient.toString()
    const derivationIndex = user.derivationIndex.toString()

    await this.pool.query(
      `INSERT INTO user_registrations (deposit_eoa, recipient, derivation_index)
       VALUES ($1, $2, $3)
       ON CONFLICT (deposit_eoa) DO UPDATE
         SET recipient        = EXCLUDED.recipient,
             derivation_index = EXCLUDED.derivation_index`,
      [eoaLower, recipientStr, derivationIndex],
    )
  }

  async getUser(eoaAddress: Address): Promise<UserRegistration | undefined> {
    const eoaLower = eoaAddress.toLowerCase()

    const result = await this.pool.query<UserRow>(
      `SELECT deposit_eoa, recipient, derivation_index
       FROM user_registrations
       WHERE deposit_eoa = $1`,
      [eoaLower],
    )

    if (result.rows.length === 0) return undefined
    return rowToUser(result.rows[0])
  }

  async listUsers(): Promise<UserRegistration[]> {
    const result = await this.pool.query<UserRow>(
      `SELECT deposit_eoa, recipient, derivation_index
       FROM user_registrations
       ORDER BY deposit_eoa`,
    )
    return result.rows.map(rowToUser)
  }

  // ── Job store ──────────────────────────────────────────────────────────────

  async addJob(job: Job): Promise<void> {
    const paramsJson = serializeJson(job.params)
    const resultJson = job.result !== undefined ? serializeJson(job.result) : null

    await this.pool.query(
      `INSERT INTO relayer_jobs
         (id, type, status, phase, params, result, error, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, to_timestamp($8 / 1000.0), to_timestamp($9 / 1000.0))`,
      [
        job.id,
        job.type,
        job.status,
        job.phase ?? null,
        paramsJson,
        resultJson,
        job.error ?? null,
        job.createdAt,
        job.updatedAt,
      ],
    )
  }

  async updateJob(id: string, updates: Partial<Job>): Promise<void> {
    // Build a dynamic SET clause from only the provided fields.
    const setClauses: string[] = ["updated_at = NOW()"]
    const values: unknown[] = []
    let paramIdx = 1

    if (updates.status !== undefined) {
      setClauses.push(`status = $${paramIdx++}`)
      values.push(updates.status)
    }
    if (updates.phase !== undefined) {
      setClauses.push(`phase = $${paramIdx++}`)
      values.push(updates.phase)
    } else if ("phase" in updates && updates.phase === undefined) {
      // Explicit undefined means clear the phase
      setClauses.push(`phase = NULL`)
    }
    if (updates.result !== undefined) {
      setClauses.push(`result = $${paramIdx++}::jsonb`)
      values.push(serializeJson(updates.result))
    }
    if (updates.error !== undefined) {
      setClauses.push(`error = $${paramIdx++}`)
      values.push(updates.error)
    }
    if (updates.params !== undefined) {
      setClauses.push(`params = $${paramIdx++}::jsonb`)
      values.push(serializeJson(updates.params))
    }

    // Always append the id as the final parameter for the WHERE clause
    values.push(id)

    await this.pool.query(
      `UPDATE relayer_jobs SET ${setClauses.join(", ")} WHERE id = $${paramIdx}`,
      values,
    )
  }

  async getJob(id: string): Promise<Job | undefined> {
    const result = await this.pool.query<JobRow>(
      `SELECT id, type, status, phase, params, result, error, created_at, updated_at
       FROM relayer_jobs
       WHERE id = $1`,
      [id],
    )

    if (result.rows.length === 0) return undefined
    return rowToJob(result.rows[0])
  }

  async findActiveWithdrawJob(l2TxHash: string): Promise<Job | undefined> {
    // The partial unique index on LOWER(params->>'l2TxHash') (migration 002)
    // guarantees at most one non-terminal row per l2TxHash — but failed jobs
    // are still kept for audit, so filter out `failed` here.
    const result = await this.pool.query<JobRow>(
      `SELECT id, type, status, phase, params, result, error, created_at, updated_at
       FROM relayer_jobs
       WHERE type = 'withdraw'
         AND LOWER(params->>'l2TxHash') = $1
         AND status <> 'failed'
       ORDER BY created_at DESC
       LIMIT 1`,
      [l2TxHash.toLowerCase()],
    )

    if (result.rows.length === 0) return undefined
    return rowToJob(result.rows[0])
  }

  async listJobs(): Promise<Job[]> {
    const result = await this.pool.query<JobRow>(
      `SELECT id, type, status, phase, params, result, error, created_at, updated_at
       FROM relayer_jobs
       ORDER BY created_at ASC`,
    )
    return result.rows.map(rowToJob)
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  async close(): Promise<void> {
    await this.pool.end()
  }
}
