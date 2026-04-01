import { describe, it, expect, beforeEach, afterEach } from "vitest"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { UserStore } from "../../src/stores/UserStore.js"

// ── Helpers ───────────────────────────────────────────────────────────────────

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "userstore-test-"))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function makeStore(): UserStore {
  const store = new UserStore(tmpDir)
  store.loadFromDisk()
  return store
}

const ALICE_ADDR = "0x" + "aa".repeat(20)
const BOB_ADDR = "0x" + "bb".repeat(20)
const CAROL_ADDR = "0x" + "cc".repeat(20)
const ALICE_GRUMPKIN = "0x" + "a1".repeat(32)
const BOB_GRUMPKIN = "0x" + "b1".repeat(32)
const CAROL_GRUMPKIN = "0x" + "c1".repeat(32)

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("UserStore", () => {
  describe("register and lookup", () => {
    it("registers a tag and retrieves it by tag and owner", async () => {
      const store = makeStore()
      await store.register("alice", ALICE_ADDR, ALICE_GRUMPKIN)

      const user = store.getByTag("alice")
      expect(user).toBeDefined()
      expect(user!.l2Address).toBe(ALICE_ADDR)
      expect(user!.grumpkinPublicKey).toBe(ALICE_GRUMPKIN)
      expect(user!.status).toBe("active")

      const owner = store.getByOwner(ALICE_ADDR)
      expect(owner).toBeDefined()
      expect(owner!.tag).toBe("alice")
      expect(owner!.editCount).toBe(0)

      expect(store.hasTag("alice")).toBe(true)
      expect(store.hasOwner(ALICE_ADDR)).toBe(true)
      expect(store.hasTag("nonexistent")).toBe(false)
      expect(store.hasOwner("0x0000")).toBe(false)
    })
  })

  describe("duplicate tag rejection", () => {
    it("rejects registering a tag that is already active", async () => {
      const store = makeStore()
      await store.register("alice", ALICE_ADDR, ALICE_GRUMPKIN)

      await expect(
        store.register("alice", BOB_ADDR, BOB_GRUMPKIN),
      ).rejects.toThrow("tag already taken")
    })
  })

  describe("duplicate owner rejection", () => {
    it("rejects registering when the l2Address already has a tag", async () => {
      const store = makeStore()
      await store.register("alice", ALICE_ADDR, ALICE_GRUMPKIN)

      await expect(
        store.register("alice2", ALICE_ADDR, ALICE_GRUMPKIN),
      ).rejects.toThrow("account already has a tag")
    })
  })

  describe("update tag", () => {
    it("retires old tag and creates new one", async () => {
      const store = makeStore()
      await store.register("alice", ALICE_ADDR, ALICE_GRUMPKIN)
      await store.updateTag("alice", "alice2", ALICE_ADDR)

      // Old tag is retired
      const oldUser = store.getByTag("alice")
      expect(oldUser).toBeDefined()
      expect(oldUser!.status).toBe("retired")
      expect(oldUser!.successor).toBe("alice2")

      // New tag is active
      const newUser = store.getByTag("alice2")
      expect(newUser).toBeDefined()
      expect(newUser!.status).toBe("active")
      expect(newUser!.l2Address).toBe(ALICE_ADDR)

      // Owner record updated
      const owner = store.getByOwner(ALICE_ADDR)
      expect(owner).toBeDefined()
      expect(owner!.tag).toBe("alice2")
      expect(owner!.previousTag).toBe("alice")
      expect(owner!.editCount).toBe(1)
    })
  })

  describe("edit limit enforcement", () => {
    it("rejects a second update", async () => {
      const store = makeStore()
      await store.register("alice", ALICE_ADDR, ALICE_GRUMPKIN)
      await store.updateTag("alice", "alice2", ALICE_ADDR)

      await expect(
        store.updateTag("alice2", "alice3", ALICE_ADDR),
      ).rejects.toThrow("edit limit reached")
    })
  })

  describe("retired tag cannot be re-registered", () => {
    it("rejects registering a tag that was retired (still in users map)", async () => {
      const store = makeStore()
      await store.register("alice", ALICE_ADDR, ALICE_GRUMPKIN)
      await store.updateTag("alice", "alice2", ALICE_ADDR)

      await expect(
        store.register("alice", BOB_ADDR, BOB_GRUMPKIN),
      ).rejects.toThrow("tag already taken")
    })
  })

  describe("owner tag mismatch on update", () => {
    it("rejects update when oldTag does not match the owner's current tag", async () => {
      const store = makeStore()
      await store.register("alice", ALICE_ADDR, ALICE_GRUMPKIN)

      await expect(
        store.updateTag("wrong-tag", "alice2", ALICE_ADDR),
      ).rejects.toThrow("tag does not belong to this account")
    })

    it("rejects update when l2Address has no tag", async () => {
      const store = makeStore()

      await expect(
        store.updateTag("alice", "alice2", ALICE_ADDR),
      ).rejects.toThrow("tag does not belong to this account")
    })
  })

  describe("concurrent register race", () => {
    it("only one of two simultaneous registers for the same tag wins", async () => {
      const store = makeStore()

      const p1 = store.register("alice", ALICE_ADDR, ALICE_GRUMPKIN)
      const p2 = store.register("alice", BOB_ADDR, BOB_GRUMPKIN)

      const results = await Promise.allSettled([p1, p2])

      const fulfilled = results.filter((r) => r.status === "fulfilled")
      const rejected = results.filter((r) => r.status === "rejected")

      expect(fulfilled).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect((rejected[0] as PromiseRejectedResult).reason.message).toBe(
        "tag already taken",
      )
    })
  })

  describe("snapshot persistence", () => {
    it("persists data and loads it into a new instance", async () => {
      const store1 = makeStore()
      await store1.register("alice", ALICE_ADDR, ALICE_GRUMPKIN)
      await store1.register("bob", BOB_ADDR, BOB_GRUMPKIN)

      // Create a fresh instance from the same directory
      const store2 = new UserStore(tmpDir)
      store2.loadFromDisk()

      expect(store2.hasTag("alice")).toBe(true)
      expect(store2.hasTag("bob")).toBe(true)
      expect(store2.hasOwner(ALICE_ADDR)).toBe(true)
      expect(store2.hasOwner(BOB_ADDR)).toBe(true)

      const aliceUser = store2.getByTag("alice")
      expect(aliceUser).toBeDefined()
      expect(aliceUser!.l2Address).toBe(ALICE_ADDR)
      expect(aliceUser!.status).toBe("active")
    })

    it("persists update state correctly", async () => {
      const store1 = makeStore()
      await store1.register("alice", ALICE_ADDR, ALICE_GRUMPKIN)
      await store1.updateTag("alice", "alice2", ALICE_ADDR)

      const store2 = new UserStore(tmpDir)
      store2.loadFromDisk()

      const oldTag = store2.getByTag("alice")
      expect(oldTag!.status).toBe("retired")
      expect(oldTag!.successor).toBe("alice2")

      const newTag = store2.getByTag("alice2")
      expect(newTag!.status).toBe("active")

      const owner = store2.getByOwner(ALICE_ADDR)
      expect(owner!.tag).toBe("alice2")
      expect(owner!.editCount).toBe(1)
    })
  })
})
