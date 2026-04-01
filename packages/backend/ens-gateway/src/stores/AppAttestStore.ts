/**
 * AppAttestStore — JSON-backed storage for App Attest key registrations.
 *
 * Maps keyId → { publicKey, l2Address, createdAt }. Persisted to disk
 * with atomic write (tmp + rename).
 */

import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"

interface AttestRecord {
  publicKey: string
  l2Address: string
  counter: number
  createdAt: number
}

export class AppAttestStore {
  private records: Record<string, AttestRecord> = {}
  private filePath: string

  constructor(dataDir: string = "./data") {
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true })
    this.filePath = join(dataDir, "app-attest.json")
    this.loadFromDisk()
  }

  private loadFromDisk(): void {
    if (!existsSync(this.filePath)) return
    try {
      this.records = JSON.parse(readFileSync(this.filePath, "utf-8"))
    } catch {
      this.records = {}
    }
  }

  private saveToDisk(): void {
    const tmp = this.filePath + ".tmp"
    writeFileSync(tmp, JSON.stringify(this.records, null, 2))
    renameSync(tmp, this.filePath)
  }

  register(keyId: string, publicKey: string, l2Address: string): void {
    this.records[keyId] = { publicKey, l2Address, counter: 0, createdAt: Date.now() }
    this.saveToDisk()
  }

  getByKeyId(keyId: string): AttestRecord | undefined {
    return this.records[keyId]
  }

  hasKeyId(keyId: string): boolean {
    return keyId in this.records
  }

  hasL2Address(l2Address: string): boolean {
    return Object.values(this.records).some((r) => r.l2Address === l2Address)
  }

  updateCounter(keyId: string, counter: number): void {
    const record = this.records[keyId]
    if (!record) throw new Error(`No record for keyId ${keyId}`)
    record.counter = counter
    this.saveToDisk()
  }
}
