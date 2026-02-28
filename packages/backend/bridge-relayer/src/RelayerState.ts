/**
 * In-memory state store for the bridge relayer.
 *
 * Holds user registrations and job records. All state is ephemeral —
 * it lives only for the lifetime of the server process.
 */

import type { Job } from "./JobQueue.js"

export interface UserRecord {
  eoaAddress: `0x${string}`
  recipientHash: `0x${string}`
  derivationIndex: number
  registeredAt: number
}

class RelayerState {
  private users = new Map<string, UserRecord>() // eoaAddress (lowercase) → UserRecord
  private jobs = new Map<string, Job>() // jobId → Job

  // ── User registrations ──────────────────────────────────────────────────────

  registerUser(data: UserRecord): void {
    this.users.set(data.eoaAddress.toLowerCase(), data)
  }

  getUser(eoaAddress: string): UserRecord | undefined {
    return this.users.get(eoaAddress.toLowerCase())
  }

  listUsers(): UserRecord[] {
    return Array.from(this.users.values())
  }

  // ── Job store ───────────────────────────────────────────────────────────────

  addJob(job: Job): void {
    this.jobs.set(job.id, job)
  }

  updateJob(id: string, update: Partial<Job>): void {
    const existing = this.jobs.get(id)
    if (existing) {
      Object.assign(existing, update, { updatedAt: Date.now() })
    }
  }

  getJob(id: string): Job | undefined {
    return this.jobs.get(id)
  }

  listJobs(): Job[] {
    return Array.from(this.jobs.values())
  }
}

// Singleton
export const relayerState = new RelayerState()
