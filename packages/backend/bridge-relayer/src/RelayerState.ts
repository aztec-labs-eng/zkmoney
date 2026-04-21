/**
 * In-memory implementation of IRelayerStore.
 *
 * Intended for use in unit tests that do not need a running Postgres instance.
 * All methods return Promises so the interface is identical to PgRelayerStore.
 *
 * NOT suitable for production — state is lost on process restart.
 */

import type { Address } from "viem"
import type { IRelayerStore } from "./db/IRelayerStore.js"
import type { UserRegistration } from "./types.js"
import type { Job } from "./JobQueue.js"

export class RelayerState implements IRelayerStore {
  private readonly users = new Map<string, UserRegistration>() // lowercase EOA → UserRegistration
  private readonly jobs = new Map<string, Job>() // jobId → Job

  // ── User registrations ────────────────────────────────────────────────────

  async registerUser(user: UserRegistration): Promise<void> {
    this.users.set(user.depositEOA.toLowerCase(), user)
  }

  async getUser(eoaAddress: Address): Promise<UserRegistration | undefined> {
    return this.users.get(eoaAddress.toLowerCase())
  }

  async listUsers(): Promise<UserRegistration[]> {
    return Array.from(this.users.values())
  }

  // ── Job store ─────────────────────────────────────────────────────────────

  async addJob(job: Job): Promise<void> {
    this.jobs.set(job.id, { ...job })
  }

  async updateJob(id: string, updates: Partial<Job>): Promise<void> {
    const existing = this.jobs.get(id)
    if (existing) {
      Object.assign(existing, updates, { updatedAt: Date.now() })
    }
  }

  async getJob(id: string): Promise<Job | undefined> {
    return this.jobs.get(id)
  }

  async findActiveWithdrawJob(l2TxHash: string): Promise<Job | undefined> {
    const target = l2TxHash.toLowerCase()
    for (const job of this.jobs.values()) {
      if (job.type !== "withdraw") continue
      if (job.status === "failed") continue
      const params = job.params as { l2TxHash?: string }
      if (params.l2TxHash && params.l2TxHash.toLowerCase() === target) return job
    }
    return undefined
  }

  async listJobs(): Promise<Job[]> {
    return Array.from(this.jobs.values())
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  async close(): Promise<void> {
    // Nothing to release for the in-memory store.
  }
}

