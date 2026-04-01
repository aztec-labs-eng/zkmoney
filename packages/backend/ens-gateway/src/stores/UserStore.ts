/**
 * UserStore — JSON-backed storage for user registrations.
 *
 * Unified store for both L2 tag resolution and L1 stealth deposits.
 * Instance-based for testability. All mutations are serialized through a
 * MutationQueue to prevent race conditions.
 */

import * as fs from "node:fs"
import * as path from "node:path"
import { MutationQueue } from "./MutationQueue.js"

// ── Data model ────────────────────────────────────────────────────────────────

export interface UserRecord {
  l2Address: string
  grumpkinPublicKey: string
  status: "active" | "retired"
  successor?: string

  /** Compressed secp256k1 spending public key — L1 stealth (optional) */
  spendingPublicKey?: string
  /** HD extended private key for ephemeral key derivation — L1 stealth (optional) */
  viewingKeyNodeXpriv?: string

  registeredAt: number
}

export interface OwnerRecord {
  tag: string
  previousTag?: string
  grumpkinPublicKey: string
  editCount: number
  registeredAt: number
}

interface Snapshot {
  users: Record<string, UserRecord>
  owners: Record<string, OwnerRecord>
}

// ── Store ─────────────────────────────────────────────────────────────────────

export class UserStore {
  /** tag → UserRecord */
  private users: Map<string, UserRecord> = new Map()
  /** l2Address → OwnerRecord */
  private owners: Map<string, OwnerRecord> = new Map()

  private readonly dataDir: string
  private readonly snapshotPath: string
  private readonly queue = new MutationQueue()

  constructor(dataDir = "./data") {
    this.dataDir = dataDir
    this.snapshotPath = path.join(dataDir, "users-snapshot.json")
  }

  // ── Persistence ───────────────────────────────────────────────────────────

  loadFromDisk(): void {
    if (!fs.existsSync(this.snapshotPath)) {
      return
    }

    try {
      const raw: Snapshot = JSON.parse(
        fs.readFileSync(this.snapshotPath, "utf8"),
      )

      for (const [tag, record] of Object.entries(raw.users)) {
        this.users.set(tag, record)
      }
      for (const [l2Address, record] of Object.entries(raw.owners)) {
        this.owners.set(l2Address, record)
      }
    } catch (error) {
      console.error("Error loading user snapshot from disk:", error)
    }
  }

  private saveToDisk(): void {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true })
    }

    const snapshot: Snapshot = {
      users: Object.fromEntries(this.users),
      owners: Object.fromEntries(this.owners),
    }

    const tmpPath = path.join(this.dataDir, "users-snapshot.tmp")
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2))
    fs.renameSync(tmpPath, this.snapshotPath)
  }

  // ── Reads (no queue needed) ───────────────────────────────────────────────

  getByTag(tag: string): UserRecord | undefined {
    return this.users.get(tag)
  }

  getByOwner(l2Address: string): OwnerRecord | undefined {
    return this.owners.get(l2Address)
  }

  hasTag(tag: string): boolean {
    return this.users.has(tag)
  }

  hasOwner(l2Address: string): boolean {
    return this.owners.has(l2Address)
  }

  getCount(): number {
    return this.users.size
  }

  clearAll(): void {
    this.users.clear()
    this.owners.clear()
    if (fs.existsSync(this.snapshotPath)) {
      fs.unlinkSync(this.snapshotPath)
    }
  }

  // ── Mutations (serialized via queue) ──────────────────────────────────────

  register(
    tag: string,
    l2Address: string,
    grumpkinPublicKey: string,
    opts?: {
      spendingPublicKey?: string
      viewingKeyNodeXpriv?: string
    },
  ): Promise<void> {
    return this.queue.enqueue(async () => {
      if (this.owners.has(l2Address)) {
        throw new Error("account already has a tag")
      }

      if (this.users.has(tag)) {
        throw new Error("tag already taken")
      }

      this.users.set(tag, {
        l2Address,
        grumpkinPublicKey,
        status: "active",
        spendingPublicKey: opts?.spendingPublicKey,
        viewingKeyNodeXpriv: opts?.viewingKeyNodeXpriv,
        registeredAt: Date.now(),
      })

      this.owners.set(l2Address, {
        tag,
        grumpkinPublicKey,
        editCount: 0,
        registeredAt: Date.now(),
      })

      this.saveToDisk()
    })
  }

  updateTag(
    oldTag: string,
    newTag: string,
    l2Address: string,
  ): Promise<void> {
    return this.queue.enqueue(async () => {
      const owner = this.owners.get(l2Address)
      if (!owner || owner.tag !== oldTag) {
        throw new Error("tag does not belong to this account")
      }

      if (owner.editCount >= 1) {
        throw new Error("edit limit reached")
      }

      if (this.users.has(newTag)) {
        throw new Error("tag already taken")
      }

      // Retire old tag
      const oldRecord = this.users.get(oldTag)!
      oldRecord.status = "retired"
      oldRecord.successor = newTag

      // Create new tag
      this.users.set(newTag, {
        l2Address,
        grumpkinPublicKey: owner.grumpkinPublicKey,
        status: "active",
        registeredAt: Date.now(),
      })

      // Update owner
      owner.tag = newTag
      owner.previousTag = oldTag
      owner.editCount += 1

      this.saveToDisk()
    })
  }
}

export default UserStore
