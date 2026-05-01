import { beforeEach, describe, expect, it, vi } from "vitest"
import { InMemoryStorage } from "../../helpers/InMemoryStorage"
import {
  BRIDGE_MIGRATION_V1_FLAG_KEY,
  runBridgeMigrationV1,
} from "../../../src/backend/bridge/migrations/v1-add-wallet-provider"

const KEY_DEPOSITS = "@obsidion/deposits/records"
const KEY_WITHDRAWALS = "@obsidion/withdrawals/records"

const ADDR_A = "0xAaAa0000000000000000000000000000000000aa"
const ADDR_B = "0xBbBb0000000000000000000000000000000000bb"

function makeDepositJson(records: Record<string, any>): string {
  return JSON.stringify(records)
}

function makeWithdrawalJson(records: Record<string, any>): string {
  return JSON.stringify(records)
}

let storage: InMemoryStorage

beforeEach(() => {
  storage = new InMemoryStorage()
})

describe("bridge.migration.v1 — empty state", () => {
  it("no-ops when no records exist; sets flag", async () => {
    const result = await runBridgeMigrationV1(storage)
    expect(result.ranThisLaunch).toBe(true)
    expect(result.depositsMutated).toBe(0)
    expect(result.withdrawalsMutated).toBe(0)
    expect(await storage.getItem(BRIDGE_MIGRATION_V1_FLAG_KEY)).toBe("true")
  })

  it("skips entirely when flag is already set", async () => {
    await storage.setItem(BRIDGE_MIGRATION_V1_FLAG_KEY, "true")
    await storage.setItem(
      KEY_DEPOSITS,
      makeDepositJson({
        [ADDR_A]: {
          depositAddress: ADDR_A,
          walletName: "Rainbow",
          // no walletProvider
        },
      }),
    )
    const result = await runBridgeMigrationV1(storage)
    expect(result.ranThisLaunch).toBe(false)

    // Untouched
    const after = JSON.parse((await storage.getItem(KEY_DEPOSITS))!)
    expect(after[ADDR_A].walletProvider).toBeUndefined()
  })
})

describe("bridge.migration.v1 — DepositRecord backfill", () => {
  it("backfills walletProvider from walletName for each known wallet", async () => {
    await storage.setItem(
      KEY_DEPOSITS,
      makeDepositJson({
        a: { depositAddress: ADDR_A, walletName: "Rainbow" },
        b: { depositAddress: ADDR_B, walletName: "MetaMask" },
        c: { depositAddress: "0xc", walletName: "Coinbase" },
        d: { depositAddress: "0xd", walletName: "Trust Wallet" },
      }),
    )

    const result = await runBridgeMigrationV1(storage)
    expect(result.depositsMutated).toBe(4)

    const after = JSON.parse((await storage.getItem(KEY_DEPOSITS))!)
    expect(after.a.walletProvider).toBe("rainbow")
    expect(after.b.walletProvider).toBe("metamask")
    expect(after.c.walletProvider).toBe("coinbase")
    expect(after.d.walletProvider).toBe("trust")
  })

  it("falls back to 'unknown' for unrecognised wallet names", async () => {
    await storage.setItem(
      KEY_DEPOSITS,
      makeDepositJson({
        a: { depositAddress: ADDR_A, walletName: "Phantom" },
        b: { depositAddress: ADDR_B }, // no walletName
      }),
    )
    await runBridgeMigrationV1(storage)
    const after = JSON.parse((await storage.getItem(KEY_DEPOSITS))!)
    expect(after.a.walletProvider).toBe("unknown")
    expect(after.b.walletProvider).toBe("unknown")
  })

  it("preserves existing walletProvider on already-migrated records", async () => {
    await storage.setItem(
      KEY_DEPOSITS,
      makeDepositJson({
        a: { depositAddress: ADDR_A, walletName: "Rainbow", walletProvider: "rainbow" },
        b: { depositAddress: ADDR_B, walletName: "MetaMask" }, // not migrated
      }),
    )
    const result = await runBridgeMigrationV1(storage)
    expect(result.depositsMutated).toBe(1) // only b
    const after = JSON.parse((await storage.getItem(KEY_DEPOSITS))!)
    expect(after.a.walletProvider).toBe("rainbow")
    expect(after.b.walletProvider).toBe("metamask")
  })

  it("matches walletName case-insensitively (handles legacy lowercase)", async () => {
    await storage.setItem(
      KEY_DEPOSITS,
      makeDepositJson({
        a: { depositAddress: ADDR_A, walletName: "rainbow" },
        b: { depositAddress: ADDR_B, walletName: "TRUST WALLET" },
      }),
    )
    await runBridgeMigrationV1(storage)
    const after = JSON.parse((await storage.getItem(KEY_DEPOSITS))!)
    expect(after.a.walletProvider).toBe("rainbow")
    expect(after.b.walletProvider).toBe("trust")
  })
})

describe("bridge.migration.v1 — WithdrawalRecord backfill", () => {
  it("sets walletProvider='unknown' for all legacy withdrawals", async () => {
    await storage.setItem(
      KEY_WITHDRAWALS,
      makeWithdrawalJson({
        w1: { localId: "w1", recipient: ADDR_A, phase: "done" },
        w2: { localId: "w2", recipient: ADDR_B, phase: "submitting" },
      }),
    )
    const result = await runBridgeMigrationV1(storage)
    expect(result.withdrawalsMutated).toBe(2)
    const after = JSON.parse((await storage.getItem(KEY_WITHDRAWALS))!)
    expect(after.w1.walletProvider).toBe("unknown")
    expect(after.w2.walletProvider).toBe("unknown")
  })

  it("preserves existing walletProvider on already-migrated withdrawals", async () => {
    await storage.setItem(
      KEY_WITHDRAWALS,
      makeWithdrawalJson({
        w1: { localId: "w1", recipient: ADDR_A, walletProvider: "rainbow" },
        w2: { localId: "w2", recipient: ADDR_B }, // no provider
      }),
    )
    const result = await runBridgeMigrationV1(storage)
    expect(result.withdrawalsMutated).toBe(1)
    const after = JSON.parse((await storage.getItem(KEY_WITHDRAWALS))!)
    expect(after.w1.walletProvider).toBe("rainbow")
    expect(after.w2.walletProvider).toBe("unknown")
  })
})

describe("bridge.migration.v1 — idempotency", () => {
  it("running twice produces the same state and mutates zero on the second pass", async () => {
    await storage.setItem(
      KEY_DEPOSITS,
      makeDepositJson({
        a: { depositAddress: ADDR_A, walletName: "Rainbow" },
      }),
    )
    await storage.setItem(
      KEY_WITHDRAWALS,
      makeWithdrawalJson({
        w1: { localId: "w1", recipient: ADDR_A },
      }),
    )

    // First pass — flag set, records mutated.
    const first = await runBridgeMigrationV1(storage)
    expect(first.ranThisLaunch).toBe(true)
    expect(first.depositsMutated).toBe(1)
    expect(first.withdrawalsMutated).toBe(1)

    // Second pass — short-circuits via flag.
    const second = await runBridgeMigrationV1(storage)
    expect(second.ranThisLaunch).toBe(false)
    expect(second.depositsMutated).toBe(0)
    expect(second.withdrawalsMutated).toBe(0)
  })

  it("recovers from partial completion: deposits done, withdrawals not, flag missing", async () => {
    // Simulate a crash that wrote deposits + withdrawals but failed to set the flag.
    await storage.setItem(
      KEY_DEPOSITS,
      makeDepositJson({
        a: { depositAddress: ADDR_A, walletName: "Rainbow", walletProvider: "rainbow" },
      }),
    )
    await storage.setItem(
      KEY_WITHDRAWALS,
      makeWithdrawalJson({
        w1: { localId: "w1", recipient: ADDR_A }, // not migrated
      }),
    )

    const result = await runBridgeMigrationV1(storage)
    expect(result.depositsMutated).toBe(0) // skipped (already has walletProvider)
    expect(result.withdrawalsMutated).toBe(1)
    expect(await storage.getItem(BRIDGE_MIGRATION_V1_FLAG_KEY)).toBe("true")
  })
})

describe("bridge.migration.v1 — robustness", () => {
  it("does not throw on corrupt or malformed JSON; leaves flag unset", async () => {
    await storage.setItem(KEY_DEPOSITS, "{not valid json")
    await storage.setItem(KEY_WITHDRAWALS, "[]") // wrong shape

    const result = await runBridgeMigrationV1(storage)

    expect(result.ranThisLaunch).toBe(true)
    expect(result.depositsMutated).toBe(0)
    expect(result.withdrawalsMutated).toBe(0)
    expect(await storage.getItem(BRIDGE_MIGRATION_V1_FLAG_KEY)).toBeNull()
  })

  it("leaves the flag unset after a partial write failure and retries cleanly", async () => {
    await storage.setItem(
      KEY_DEPOSITS,
      makeDepositJson({
        a: { depositAddress: ADDR_A, walletName: "Rainbow" },
      }),
    )
    await storage.setItem(
      KEY_WITHDRAWALS,
      makeWithdrawalJson({
        w1: { localId: "w1", recipient: ADDR_A },
      }),
    )

    const originalSetItem = storage.setItem.bind(storage)
    let failWithdrawalWrite = true
    vi.spyOn(storage, "setItem").mockImplementation(async (key, value) => {
      if (key === KEY_WITHDRAWALS && failWithdrawalWrite) {
        failWithdrawalWrite = false
        throw new Error("simulated withdrawal write failure")
      }
      await originalSetItem(key, value)
    })

    const first = await runBridgeMigrationV1(storage)

    expect(first.ranThisLaunch).toBe(true)
    expect(first.depositsMutated).toBe(1)
    expect(first.withdrawalsMutated).toBe(0)
    expect(await storage.getItem(BRIDGE_MIGRATION_V1_FLAG_KEY)).toBeNull()
    expect(JSON.parse((await storage.getItem(KEY_DEPOSITS))!).a.walletProvider).toBe(
      "rainbow",
    )
    expect(JSON.parse((await storage.getItem(KEY_WITHDRAWALS))!).w1.walletProvider).toBeUndefined()

    const second = await runBridgeMigrationV1(storage)

    expect(second.ranThisLaunch).toBe(true)
    expect(second.depositsMutated).toBe(0)
    expect(second.withdrawalsMutated).toBe(1)
    expect(await storage.getItem(BRIDGE_MIGRATION_V1_FLAG_KEY)).toBe("true")
    expect(JSON.parse((await storage.getItem(KEY_WITHDRAWALS))!).w1.walletProvider).toBe(
      "unknown",
    )
  })
})
