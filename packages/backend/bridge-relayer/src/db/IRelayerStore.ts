/**
 * IRelayerStore — async interface for bridge-relayer persistent state.
 *
 * Both PgRelayerStore (Postgres, production) and RelayerState (in-memory,
 * tests) implement this interface so consumers are decoupled from the
 * backing store.
 */

import type { Address } from "viem"
import type { UserRegistration } from "../types.js"
import type { Job } from "../JobQueue.js"

export interface IRelayerStore {
  // ── User registrations ────────────────────────────────────────────────────

  /**
   * Persist a user registration.
   * If a registration already exists for the same depositEOA, it is replaced
   * (upsert semantics — idempotent).
   * EOA addresses are normalized to lowercase before storage.
   */
  registerUser(user: UserRegistration): Promise<void>

  /**
   * Retrieve a user registration by their L1 deposit EOA.
   * The lookup is case-insensitive — the address is lowercased before querying.
   * Returns undefined when no registration exists for the given address.
   */
  getUser(eoaAddress: Address): Promise<UserRegistration | undefined>

  /**
   * Return all registered users, in no guaranteed order.
   */
  listUsers(): Promise<UserRegistration[]>

  // ── Job store ─────────────────────────────────────────────────────────────

  /**
   * Persist a new job record. Assumes the job does not already exist.
   * The caller must ensure IDs are unique (e.g. generated with crypto.randomUUID).
   */
  addJob(job: Job): Promise<void>

  /**
   * Apply a partial update to an existing job.
   * Only the supplied fields are changed; all other fields are preserved.
   * `updatedAt` is always refreshed to the current time.
   * No-ops silently if the job ID does not exist.
   */
  updateJob(id: string, updates: Partial<Job>): Promise<void>

  /**
   * Retrieve a job by its ID.
   * Returns undefined when the ID is not found.
   */
  getJob(id: string): Promise<Job | undefined>

  /**
   * Look up a non-terminal withdraw job by its L2 tx hash.
   * Used by POST /withdraw to enforce server-side idempotency — a second
   * POST for the same l2TxHash returns the existing jobId instead of
   * queueing a duplicate.
   *
   * - Matches type='withdraw' only (sweep jobs have no l2TxHash).
   * - Case-insensitive: the stored value is lowercased for comparison.
   * - Returns undefined if no matching job exists OR if the only matching
   *   job is terminal (`failed`) — allowing the client to retry after a
   *   terminal failure without being blocked by the stale job.
   */
  findActiveWithdrawJob(l2TxHash: string): Promise<Job | undefined>

  /**
   * Return all jobs, in no guaranteed order.
   */
  listJobs(): Promise<Job[]>

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  /**
   * Release underlying resources (e.g. close the database connection pool).
   * Must be called on application shutdown.
   */
  close(): Promise<void>
}
