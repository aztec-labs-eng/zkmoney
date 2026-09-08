/**
 * Post-submit bookkeeping failures must not fail a sponsored flow: once the tx
 * is on chain, a throwing activity-row write (e.g. localStorage quota) may not
 * discard the share link or mark the create as failed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  TransactionStorage,
  TxLifecycleService,
  type IStorageAdapter,
  type PaylinkTransaction,
} from "@obsidion/front-core"

const { TX_HASH, ACCOUNT, TOKEN_ADDR, SECRET, INIT_HASH } = vi.hoisted(() => ({
  TX_HASH: `0x${"ab".repeat(32)}`,
  ACCOUNT: `0x${"22".repeat(32)}`,
  TOKEN_ADDR: `0x${"33".repeat(32)}`,
  SECRET: `0x${"44".repeat(32)}`,
  INIT_HASH: `0x${"55".repeat(32)}`,
}))

vi.mock("@obsidion/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@obsidion/sdk")>()
  const params = {
    txHash: TX_HASH,
    secret: { toString: () => SECRET },
    initHash: { toString: () => INIT_HASH },
    taggingSecret: undefined,
    taggingPublicKey: { toBuffer: () => new Uint8Array(32) },
  }
  return {
    ...actual,
    encodePaylinkInline: () => "fragment123",
    PaylinkService: class {
      on() {}
      off() {}
      async createSponsoredPaylink(
        _p: unknown,
        _s: unknown,
        opts: { onPrepared: (prepared: unknown) => Promise<void> },
      ) {
        await opts.onPrepared(params)
        return params
      }
    },
  }
})
vi.mock("../src/features/onboarding/accountSetup", () => ({
  claimSponsorContext: async () => ({
    fpcAddress: { toString: () => `0x${"66".repeat(32)}` },
    fpcArtifact: {},
    policy: {},
    railId: 1,
    subscribe: undefined,
  }),
  claimSponsorRail: vi.fn(),
  noteSubscribed: vi.fn(),
}))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: vi.fn() }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => ({ toString: () => "0x1" }) }),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ network: "sandbox" }),
}))
vi.mock("../src/lib/analytics", () => ({
  amountBucket: () => "small",
  firePaylinkEvent: vi.fn(),
  paylinkPh: async () => "ph",
}))

const { createSponsoredLink } = await import("../src/features/paylink/sponsoredPaylink")

function memStorage(): IStorageAdapter {
  const m = new Map<string, string>()
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => {
      m.set(k, v)
    },
    removeItem: async (k) => {
      m.delete(k)
    },
    clear: async () => {
      m.clear()
    },
  }
}

const deps = {
  wallet: {
    node: {
      getBlockData: async () => ({ header: { globalVariables: { timestamp: 1000n } } }),
    },
  },
  account: { getAddress: () => ({ toString: () => ACCOUNT }) },
  tokenService: {
    tokenAddress: TOKEN_ADDR,
    fetchTokenInformation: async () => ({
      address: TOKEN_ADDR,
      name: "DAI",
      symbol: "DAI",
      decimals: 6,
    }),
  },
  contractService: {},
  teeSigner: {},
} as never

describe("sponsored paylink post-submit bookkeeping", () => {
  let store: TransactionStorage

  beforeEach(async () => {
    const storage = memStorage()
    ;(TransactionStorage as unknown as { instance: TransactionStorage | null }).instance = null
    await storage.setItem("obsidion_transactions", "[]")
    store = TransactionStorage.get(storage)
  })

  afterEach(() => vi.restoreAllMocks())

  it("create still returns the link when the row write throws after submit", async () => {
    vi.spyOn(TxLifecycleService.getInstance(), "patchTxHashForQueue").mockRejectedValue(
      new Error("QuotaExceededError"),
    )
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    const link = await createSponsoredLink(deps, "25")

    expect(link.fragment).toBe("fragment123")
    expect(link.txHash).toBe(TX_HASH)
    expect(warn).toHaveBeenCalled()
    const [row] = (await store.getTransactions()) as PaylinkTransaction[]
    expect(row.status).not.toBe("failed")
  })
})
