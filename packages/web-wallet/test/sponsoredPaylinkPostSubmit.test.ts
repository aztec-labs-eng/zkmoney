/**
 * Post-submit bookkeeping failures must not fail a sponsored flow: once the tx
 * is on chain, a throwing activity-row write (e.g. localStorage quota) may not
 * discard the assembled share link or mark the create as failed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TransactionStorage, TxLifecycleService, type IStorageAdapter } from "@obsidion/front-core"

const TX_HASH = `0x${"ab".repeat(32)}`
const ACCOUNT = `0x${"22".repeat(32)}`
const TOKEN_ADDR = `0x${"33".repeat(32)}`
const SECRET = `0x${"44".repeat(32)}`
const INIT_HASH = `0x${"55".repeat(32)}`

vi.mock("@obsidion/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@obsidion/sdk")>()
  return {
    ...actual,
    loadClaimFpcPolicy: async () => ({
      policy: {},
      fpcAddress: { toString: () => `0x${"66".repeat(32)}` },
    }),
    encodePaylinkInline: () => "fragment123",
    PaylinkService: class {
      on() {}
      off() {}
      async createSponsoredPaylink() {
        return {
          txHash: TX_HASH,
          secret: { toString: () => SECRET },
          initHash: { toString: () => INIT_HASH, toBuffer: () => new Uint8Array(32) },
          taggingSecret: undefined,
        }
      }
    },
  }
})
vi.mock("../src/features/onboarding/accountSetup", () => ({
  subscribeContext: async () => undefined,
  noteSubscribed: vi.fn(),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => ({ toString: () => "0x1" }) }),
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("../src/lib/analytics", () => ({
  amountBucket: () => "small",
  firePaylinkEvent: vi.fn(),
  paylinkPh: async () => "ph",
}))

import { createSponsoredLink, type SponsoredPaylinkDeps } from "../src/features/paylink/sponsoredPaylink"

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
      getBlock: async () => ({ header: { globalVariables: { timestamp: 1000n } } }),
    },
  },
  account: { getAddress: () => ({ toString: () => ACCOUNT }) },
  tokenService: {
    tokenAddress: TOKEN_ADDR,
    fetchTokenInformation: async () => ({
      address: TOKEN_ADDR,
      name: "BOLD",
      symbol: "BOLD",
      decimals: 6,
    }),
  },
  contractService: { getArtifactForContract: async () => ({}) },
  teeSigner: {},
} as unknown as SponsoredPaylinkDeps

describe("sponsored paylink post-submit bookkeeping", () => {
  beforeEach(async () => {
    const storage = memStorage()
    ;(TransactionStorage as unknown as { instance: TransactionStorage | null }).instance = null
    await storage.setItem("obsidion_transactions", "[]")
    TransactionStorage.get(storage)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("create still returns the link when the row write throws after submit", async () => {
    vi.spyOn(TxLifecycleService.getInstance(), "patchTxHashForQueue").mockRejectedValue(
      new Error("QuotaExceededError"),
    )
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    const link = await createSponsoredLink(deps, "25")

    expect(link.fragment).toBe("fragment123")
    expect(link.url).toContain("#fragment123")
    expect(warn).toHaveBeenCalled()
  })
})
