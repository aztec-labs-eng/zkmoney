import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { signOut } from "../src/features/identity/signOut"
import { MIGRATION_LOCK, setActiveRollup } from "../src/platform/storage/rollupStorage"
import {
  closeWalletStore,
  openWalletStore,
  walletStorage,
} from "../src/platform/storage/walletStorage"
import { withWebLock } from "../src/platform/storage/webLock"
import { sandboxProfile } from "./fixtures/sandboxProfile"
import { testWalletDbs } from "./support/fakeWalletDb"

const dbs = testWalletDbs()
const TUPLE = ["webwallet.storageId", "webwallet.credentialId", "webwallet.msk"] as const

function seedSession(state: Map<string, string>) {
  state.set("webwallet.storageId", "s")
  state.set("webwallet.credentialId", "c")
  state.set("webwallet.msk", "k")
  state.set("obsidion.s.contacts", "[1]")
}

const hasTuple = (state: Map<string, string>) => TUPLE.some((key) => state.has(key))

beforeEach(async () => {
  await closeWalletStore()
  seedSession(dbs.db("7").state)
  seedSession(dbs.db("8").state)
  dbs.db("9").imported = true
  seedSession(dbs.db("9").state)
  localStorage.setItem("zkm_wallet_imported.9", "done")
  setActiveRollup("9")
  await openWalletStore("9", { persistent: true })
})

afterEach(() => {
  localStorage.clear()
  setActiveRollup(sandboxProfile().shared.rollupVersion)
})

describe("signOut across rollups", () => {
  it("clears the session from every rollup's database and localStorage partition", async () => {
    localStorage.setItem("rollup.7.webwallet.msk", "k7")
    localStorage.setItem("rollup.9.webwallet.msk", "late")
    await signOut()
    for (const version of ["7", "8", "9"]) expect(hasTuple(dbs.db(version).state)).toBe(false)
    expect(dbs.db("7").state.get("obsidion.s.contacts")).toBe("[1]")
    expect(localStorage.getItem("rollup.7.webwallet.msk")).toBeNull()
    expect(localStorage.getItem("rollup.9.webwallet.msk")).toBeNull()
    expect(walletStorage.getItem("webwallet.msk")).toBeNull()
    expect(dbs.db("7").held).toBe(false)
  })

  it("removes nothing anywhere when another tab holds a rollup's database", async () => {
    const tab7 = await dbs.open("7", true)
    localStorage.setItem("rollup.8.webwallet.msk", "k8")
    try {
      await expect(signOut()).rejects.toThrow(/Close your other zk.money tabs/)
      for (const version of ["7", "8", "9"]) expect(hasTuple(dbs.db(version).state)).toBe(true)
      expect(localStorage.getItem("rollup.8.webwallet.msk")).toBe("k8")
      expect(walletStorage.getItem("webwallet.msk")).toBe("k")
      expect(dbs.db("8").held).toBe(false)
    } finally {
      await tab7.close()
    }
  })

  it("keeps the removals already made when a later one fails, and a retry finishes", async () => {
    dbs.onApply = (version) => {
      if (version === "8") throw new Error("disk")
    }
    await expect(signOut()).rejects.toThrow("disk")
    const cleared = ["7", "8"].filter((version) => !hasTuple(dbs.db(version).state))
    expect(cleared).toHaveLength(1)
    expect(hasTuple(dbs.db("9").state)).toBe(true)
    dbs.onApply = undefined
    await signOut()
    for (const version of ["7", "8", "9"]) expect(hasTuple(dbs.db(version).state)).toBe(false)
  })

  it("leaves the active session saved when its own transaction fails", async () => {
    dbs.onApply = (version) => {
      if (version === "9") throw new Error("disk")
    }
    await expect(signOut()).rejects.toThrow("disk")
    expect(walletStorage.getItem("webwallet.msk")).toBe("k")
    expect(dbs.db("9").state.get("webwallet.msk")).toBe("k")
  })

  it("stays on this rollup for a sign-out the user did not ask for", async () => {
    await signOut({ keepPointers: true, localOnly: true })
    expect(hasTuple(dbs.db("7").state)).toBe(true)
    expect(dbs.db("9").state.get("webwallet.msk")).toBeUndefined()
    expect(dbs.db("9").state.get("webwallet.storageId")).toBe("s")
  })

  it("keeps the wizard's pointers but still clears other rollups", async () => {
    await signOut({ keepPointers: true })
    expect(hasTuple(dbs.db("7").state)).toBe(false)
    expect(dbs.db("9").state.get("webwallet.storageId")).toBe("s")
    expect(dbs.db("9").state.get("webwallet.msk")).toBeUndefined()
  })

  it("never touches real databases or localStorage from an in-memory store", async () => {
    await closeWalletStore()
    await openWalletStore("9", { persistent: false })
    localStorage.setItem("rollup.7.webwallet.msk", "k7")
    await signOut()
    expect(hasTuple(dbs.db("7").state)).toBe(true)
    expect(localStorage.getItem("rollup.7.webwallet.msk")).toBe("k7")
  })

  describe("racing another tab's first boot", () => {
    const otherTabBoot = () =>
      withWebLock(MIGRATION_LOCK, async () => {
        const db = await dbs.open("6", true)
        const session = TUPLE.map((key) => localStorage.getItem(`rollup.6.${key}`))
        await db.apply(
          TUPLE.flatMap((key, i) => (session[i] === null ? [] : [[key, session[i]] as const])),
          true,
        )
        return db
      })

    beforeEach(() => {
      localStorage.setItem("rollup.6.webwallet.storageId", "s")
      localStorage.setItem("rollup.6.webwallet.msk", "k6")
    })

    it("rejects when the other tab's import got there first", async () => {
      const tab6 = await otherTabBoot()
      try {
        await expect(signOut()).rejects.toThrow(/Close your other zk.money tabs/)
      } finally {
        await tab6.close()
      }
    })

    it("leaves no session for the other tab to import when logout got there first", async () => {
      const logout = signOut()
      const boot = otherTabBoot()
      await logout
      const tab6 = await boot
      await tab6.close()
      expect(hasTuple(dbs.db("6").state)).toBe(false)
    })
  })
})
