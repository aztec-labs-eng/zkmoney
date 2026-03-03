/**
 * In-memory state store for the bridge relayer.
 *
 * Holds user registrations, job records, and paylink records.
 * Paylink records are persisted to JSON for refund tracking across restarts.
 */

import * as fs from "fs"
import * as path from "path"
import type { Job } from "./JobQueue.js"

export interface UserRecord {
  eoaAddress: `0x${string}`
  recipientHash: `0x${string}`
  derivationIndex: number
  registeredAt: number
}

export interface PaylinkRecord {
  id: string                    // sweep jobId
  paylinkAddress: string        // L2 paylink contract address
  paylinkSecret: string         // Fr serialized (needed for authwit)
  paylinkType: string           // "l1SendToEmail" | "l1TwitterTLS"
  constructorArgs: string       // JSON serialized
  untilClaimable: number        // Unix seconds — refund_deposit after this
  fromClaimable: number         // Unix seconds
  amount: string                // bigint serialized
  l1SenderAddress: string       // Raw ETH address for refund destination
  senderHash: string            // Poseidon2(l1SenderAddress)
  tokenAddress: string          // L2 token address
  bridgeAddress: string         // L2 bridge address
  l1ChainId: string
  portalAddress: string
  claimBlockNumber?: number     // From claim_private tx receipt
  status: "active" | "claimed" | "refunding" | "refunded" | "failed"
  createdAt: number
}

class RelayerState {
  private users = new Map<string, UserRecord>() // eoaAddress (lowercase) → UserRecord
  private jobs = new Map<string, Job>() // jobId → Job
  private paylinks = new Map<string, PaylinkRecord>() // paylinkAddress → PaylinkRecord
  private paylinkDataDir = path.join(process.cwd(), "data")
  private paylinkDataFile = path.join(this.paylinkDataDir, "paylink-refunds.json")
  private paylinkInitialized = false

  // ── Paylink persistence ─────────────────────────────────────────────────────

  private ensurePaylinkInitialized(): void {
    if (this.paylinkInitialized) return
    try {
      if (!fs.existsSync(this.paylinkDataDir)) {
        fs.mkdirSync(this.paylinkDataDir, { recursive: true })
      }
      if (fs.existsSync(this.paylinkDataFile)) {
        const fileData = JSON.parse(fs.readFileSync(this.paylinkDataFile, "utf8"))
        for (const [key, data] of Object.entries(fileData)) {
          this.paylinks.set(key, data as PaylinkRecord)
        }
        console.log(`[RelayerState] Loaded ${this.paylinks.size} paylink records from disk`)
      }
    } catch (error) {
      console.error("[RelayerState] Error loading paylink data from disk:", error)
    }
    this.paylinkInitialized = true
  }

  private savePaylinksToDisk(): void {
    try {
      if (!fs.existsSync(this.paylinkDataDir)) {
        fs.mkdirSync(this.paylinkDataDir, { recursive: true })
      }
      const data: Record<string, PaylinkRecord> = {}
      for (const [key, record] of this.paylinks.entries()) {
        data[key] = record
      }
      fs.writeFileSync(this.paylinkDataFile, JSON.stringify(data, null, 2))
    } catch (error) {
      console.error("[RelayerState] Error saving paylink data to disk:", error)
    }
  }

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

  // ── Paylink store ─────────────────────────────────────────────────────────

  addPaylink(record: PaylinkRecord): void {
    this.ensurePaylinkInitialized()
    this.paylinks.set(record.paylinkAddress, record)
    this.savePaylinksToDisk()
    console.log(`[RelayerState] Added paylink record: ${record.paylinkAddress}`)
  }

  getPaylink(paylinkAddress: string): PaylinkRecord | undefined {
    this.ensurePaylinkInitialized()
    return this.paylinks.get(paylinkAddress)
  }

  updatePaylink(paylinkAddress: string, update: Partial<PaylinkRecord>): void {
    this.ensurePaylinkInitialized()
    const existing = this.paylinks.get(paylinkAddress)
    if (existing) {
      Object.assign(existing, update)
      this.savePaylinksToDisk()
    }
  }

  getExpiredPaylinks(): PaylinkRecord[] {
    this.ensurePaylinkInitialized()
    const now = Math.floor(Date.now() / 1000)
    return Array.from(this.paylinks.values()).filter(
      (r) => r.status === "active" && now > r.untilClaimable,
    )
  }

  listPaylinks(): PaylinkRecord[] {
    this.ensurePaylinkInitialized()
    return Array.from(this.paylinks.values())
  }
}

// Singleton
export const relayerState = new RelayerState()
