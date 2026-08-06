import { beforeEach, describe, expect, it } from "vitest"
import {
  BalanceStorage,
  BALANCE_STORAGE_KEY,
  type IStorageAdapter,
} from "../../src/core/storages/index"

class InMemoryStorage implements IStorageAdapter {
  private store = new Map<string, string>()

  async getItem(key: string): Promise<string | null> {
    return this.store.has(key) ? this.store.get(key)! : null
  }

  async setItem(key: string, value: string): Promise<void> {
    this.store.set(key, value)
  }

  async removeItem(key: string): Promise<void> {
    this.store.delete(key)
  }

  async clear(): Promise<void> {
    this.store.clear()
  }

  // Test-only helpers
  raw(key: string): string | undefined {
    return this.store.get(key)
  }

  seed(key: string, value: string): void {
    this.store.set(key, value)
  }
}

const SCOPE = "sandbox:0xacct"
const SCOPE_B = "testnet:0xacct"
const TOKEN_A = "0x" + "a".repeat(64)
const TOKEN_B = "0x" + "b".repeat(64)

const resetSingletons = () => {
  ;(BalanceStorage as unknown as { instance: BalanceStorage | null }).instance = null
}

const setup = () => {
  resetSingletons()
  const adapter = new InMemoryStorage()
  const balances = BalanceStorage.get(adapter)
  return { adapter, balances }
}

describe("BalanceStorage (flat per-token shape)", () => {
  beforeEach(() => {
    resetSingletons()
  })

  describe("happy path", () => {
    it("round-trips a balance via updateBalance + getBalance", async () => {
      const { balances } = setup()
      await balances.updateBalance(SCOPE, TOKEN_A, 100n)
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBe(100n)
    })

    it("returns undefined for unknown token on a fresh adapter", async () => {
      const { balances } = setup()
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBeUndefined()
    })

    it("supports multiple tokens", async () => {
      const { balances } = setup()
      await balances.updateBalance(SCOPE, TOKEN_A, 100n)
      await balances.updateBalance(SCOPE, TOKEN_B, 200n)
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBe(100n)
      expect(await balances.getBalance(SCOPE, TOKEN_B)).toBe(200n)
    })

    it("overwrites on repeated updateBalance", async () => {
      const { balances } = setup()
      await balances.updateBalance(SCOPE, TOKEN_A, 100n)
      await balances.updateBalance(SCOPE, TOKEN_A, 250n)
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBe(250n)
    })

    it("isolates the same token across scopes (network/account)", async () => {
      const { balances } = setup()
      await balances.updateBalance(SCOPE, TOKEN_A, 100n)
      expect(await balances.getBalance(SCOPE_B, TOKEN_A)).toBeUndefined()
      await balances.updateBalance(SCOPE_B, TOKEN_A, 900n)
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBe(100n)
    })
  })

  describe("removeBalance", () => {
    it("removes a stored balance", async () => {
      const { balances } = setup()
      await balances.updateBalance(SCOPE, TOKEN_A, 100n)
      await balances.removeBalance(SCOPE, TOKEN_A)
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBeUndefined()
    })

    it("is a no-op on missing token (does not throw)", async () => {
      const { balances } = setup()
      await expect(balances.removeBalance(SCOPE, TOKEN_A)).resolves.toBeUndefined()
    })
  })

  describe("clear", () => {
    it("removes all balances", async () => {
      const { balances } = setup()
      await balances.updateBalance(SCOPE, TOKEN_A, 100n)
      await balances.updateBalance(SCOPE, TOKEN_B, 200n)
      await balances.clear()
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBeUndefined()
      expect(await balances.getBalance(SCOPE, TOKEN_B)).toBeUndefined()
    })
  })

  describe("validate-and-clear", () => {
    it("treats a fresh adapter as empty (no throw)", async () => {
      const { balances, adapter } = setup()
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBeUndefined()
      expect(adapter.raw(BALANCE_STORAGE_KEY)).toBeUndefined()
    })

    it("clears the key when persisted JSON is null", async () => {
      const { balances, adapter } = setup()
      adapter.seed(BALANCE_STORAGE_KEY, "null")
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBeUndefined()
      expect(adapter.raw(BALANCE_STORAGE_KEY)).toBeUndefined()
    })

    it("clears the key when persisted shape is the old per-account map", async () => {
      const { balances, adapter } = setup()
      adapter.seed(BALANCE_STORAGE_KEY, JSON.stringify({ [TOKEN_A]: { [TOKEN_B]: "100" } }))
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBeUndefined()
      expect(adapter.raw(BALANCE_STORAGE_KEY)).toBeUndefined()
    })

    it("clears the key when JSON is corrupt", async () => {
      const { balances, adapter } = setup()
      adapter.seed(BALANCE_STORAGE_KEY, "{not-json")
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBeUndefined()
      expect(adapter.raw(BALANCE_STORAGE_KEY)).toBeUndefined()
    })

    it("clears the key when a balance string is not BigInt-parseable (decimal)", async () => {
      const { balances, adapter } = setup()
      adapter.seed(BALANCE_STORAGE_KEY, JSON.stringify({ [TOKEN_A]: "1.5" }))
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBeUndefined()
      expect(adapter.raw(BALANCE_STORAGE_KEY)).toBeUndefined()
    })

    it("clears the key when a balance string is not BigInt-parseable (alpha)", async () => {
      const { balances, adapter } = setup()
      adapter.seed(BALANCE_STORAGE_KEY, JSON.stringify({ [TOKEN_A]: "abc" }))
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBeUndefined()
      expect(adapter.raw(BALANCE_STORAGE_KEY)).toBeUndefined()
    })

    it("clears the key when a value is not a string", async () => {
      const { balances, adapter } = setup()
      adapter.seed(BALANCE_STORAGE_KEY, JSON.stringify({ [TOKEN_A]: 100 }))
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBeUndefined()
      expect(adapter.raw(BALANCE_STORAGE_KEY)).toBeUndefined()
    })

    it("preserves an empty object as valid empty state (does not clear)", async () => {
      const { balances, adapter } = setup()
      adapter.seed(BALANCE_STORAGE_KEY, JSON.stringify({}))
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBeUndefined()
      // {} is valid new-shape data — key stays intact.
      expect(adapter.raw(BALANCE_STORAGE_KEY)).toBe("{}")
    })

    it("hydrates a valid persisted shape", async () => {
      const { balances, adapter } = setup()
      adapter.seed(BALANCE_STORAGE_KEY, JSON.stringify({ [`${SCOPE}:${TOKEN_A}`]: "42" }))
      expect(await balances.getBalance(SCOPE, TOKEN_A)).toBe(42n)
    })
  })
})
