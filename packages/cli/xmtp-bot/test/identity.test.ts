import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  loadExistingIdentity,
  loadOrCreateIdentity,
  updatePersistedIdentity,
} from "../src/identity.ts"

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "xmtp-bot-test-"))
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

describe("loadOrCreateIdentity", () => {
  test("first call generates and persists; second call returns the same secret", async () => {
    const a = await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })
    expect(existsSync(a.identityFilePath)).toBe(true)
    expect(a.persisted.tag).toBe("alice")
    expect(a.persisted.network).toBe("sandbox")
    expect(a.persisted.secret).toMatch(/^0x[0-9a-f]{64}$/)
    expect(a.persisted.xmtpAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(a.persisted.taggingPublicKey).toMatch(/^0x/)

    const b = await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })
    expect(b.persisted.secret).toBe(a.persisted.secret)
    expect(b.persisted.xmtpAddress).toBe(a.persisted.xmtpAddress)
    expect(b.persisted.taggingPublicKey).toBe(a.persisted.taggingPublicKey)
    expect(b.persisted.createdAt).toBe(a.persisted.createdAt)
  })

  test("--fresh wipes existing identity and SQLite files", async () => {
    const a = await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })
    // simulate XMTP DB files
    writeFileSync(a.dbPath, "x")
    writeFileSync(`${a.dbPath}-wal`, "x")
    writeFileSync(`${a.dbPath}-shm`, "x")

    const b = await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: true, home })
    expect(b.persisted.secret).not.toBe(a.persisted.secret)
    expect(existsSync(a.dbPath)).toBe(false)
    expect(existsSync(`${a.dbPath}-wal`)).toBe(false)
    expect(existsSync(`${a.dbPath}-shm`)).toBe(false)
  })

  test("dbEncryptionKey is deterministic from the same secret", async () => {
    const a = await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })
    const b = await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })
    expect(Buffer.from(a.dbEncryptionKey).toString("hex")).toBe(
      Buffer.from(b.dbEncryptionKey).toString("hex"),
    )
    expect(a.dbEncryptionKey.length).toBe(32)
  })

  test("identity file with missing required fields throws", async () => {
    const a = await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })
    const raw = JSON.parse(readFileSync(a.identityFilePath, "utf8"))
    delete raw.taggingPublicKey
    writeFileSync(a.identityFilePath, JSON.stringify(raw))
    await expect(
      loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home }),
    ).rejects.toThrow(/missing required field: taggingPublicKey/)
  })

  test("tampered xmtpAddress is detected", async () => {
    const a = await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })
    const raw = JSON.parse(readFileSync(a.identityFilePath, "utf8"))
    raw.xmtpAddress = "0x" + "ff".repeat(20)
    writeFileSync(a.identityFilePath, JSON.stringify(raw))
    await expect(
      loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home }),
    ).rejects.toThrow(/Identity tamper detected.*xmtpAddress/)
  })

  test("tampered taggingPublicKey is detected", async () => {
    const a = await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })
    const raw = JSON.parse(readFileSync(a.identityFilePath, "utf8"))
    raw.taggingPublicKey = "0x" + "00".repeat(32)
    writeFileSync(a.identityFilePath, JSON.stringify(raw))
    await expect(
      loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home }),
    ).rejects.toThrow(/Identity tamper detected.*taggingPublicKey/)
  })

  test("identity file with mismatched tag throws", async () => {
    await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })
    // Manually write a file at bob.json that claims tag "alice"
    const bobPath = join(home, "bob.json")
    const aliceRaw = readFileSync(join(home, "alice.json"), "utf8")
    writeFileSync(bobPath, aliceRaw)
    await expect(
      loadOrCreateIdentity({ tag: "bob", network: "sandbox", fresh: false, home }),
    ).rejects.toThrow(/is for tag "alice", not "bob"/)
  })

  test("invalid tag with disallowed chars is rejected", async () => {
    await expect(
      loadOrCreateIdentity({ tag: "bad/tag", network: "sandbox", fresh: false, home }),
    ).rejects.toThrow(/Invalid tag/)
  })

  test("xmtpAddress matches deriveXmtpSigner output for the persisted secret", async () => {
    const a = await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })
    expect(a.xmtpSigner.address).toBe(a.persisted.xmtpAddress)
  })
})

describe("loadExistingIdentity", () => {
  test("throws instead of creating a new identity when the tag was not registered", async () => {
    await expect(loadExistingIdentity({ tag: "alice", network: "sandbox", home })).rejects.toThrow(
      /Run register first/,
    )
    expect(existsSync(join(home, "alice.json"))).toBe(false)
  })

  test("loads a previously created identity without changing the XMTP address", async () => {
    const created = await loadOrCreateIdentity({
      tag: "alice",
      network: "sandbox",
      fresh: false,
      home,
    })

    const loaded = await loadExistingIdentity({ tag: "alice", network: "sandbox", home })

    expect(loaded.persisted.secret).toBe(created.persisted.secret)
    expect(loaded.persisted.xmtpAddress).toBe(created.persisted.xmtpAddress)
  })
})

describe("updatePersistedIdentity", () => {
  test("persists l2Address and lastRegistered; subsequent load returns them", async () => {
    const a = await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })
    updatePersistedIdentity(a, {
      l2Address: "0x" + "11".repeat(32),
      lastRegistered: new Date().toISOString(),
    })

    const b = await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })
    expect(b.persisted.l2Address).toBe("0x" + "11".repeat(32))
    expect(b.persisted.lastRegistered).toBeDefined()
  })
})
