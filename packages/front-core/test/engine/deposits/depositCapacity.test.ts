/**
 * The page's capacity registry: one store per bucket for every consumer, reads bound to the page's L1 client and
 * the key's chain, bounded by the Aztec node's synced L1 time (the pre-boot node, then the booted one), and the
 * active deployment's key taken from the manifest tuple.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import {
  activeCapacityKey,
  depositCapacityRegistry,
  depositCapacityStore,
} from "../../../src/engine/deposits/depositCapacity"
import type { PortalCapacityRegistry } from "../../../src/oxide/portalCapacityStore"
import { queries } from "../../../src/engine/runtime/query"
import type { ServiceState } from "../../../src/engine/runtime/service"
import { memoryStore } from "../../../src/engine/store/store"

const CHAIN = 11155111
const PORTAL = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01"
const OTHER_PORTAL = "0x1111111111111111111111111111111111111111"
const TOKEN = "0x2222222222222222222222222222222222222222"
const ROW_TOKEN = "0x3333333333333333333333333333333333333333"

const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000))
/** An Aztec node as the reference sees it; `synced` is read on every call. */
const makeNode = (chainId = CHAIN) => {
  const node = {
    synced: undefined as bigint | undefined | "now",
    getChainId: vi.fn(async () => chainId),
    getSyncedL1Timestamp: vi.fn(async () => (node.synced === "now" ? nowSeconds() : node.synced)),
  }
  node.synced = "now"
  return node
}
let preBoot = makeNode()
const reads: { address: string; functionName: string }[] = []
const client = {
  getChainId: async () => CHAIN,
  getBlock: async () => ({ number: 10n, timestamp: nowSeconds() }),
  readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
    reads.push({ address, functionName })
    return {
      UNDERLYING: TOKEN,
      RATE: 1n,
      GLOBAL_LIMIT: 100n,
      getCurrentAvailable: 40n,
      decimals: 18,
    }[functionName]
  },
}
const tuple = {
  fail: false,
  chainId: String(CHAIN) as string | undefined,
  underlying: undefined as string | undefined,
}
const fetchFailed = new Error()
const chain = {
  oxideTuple: {
    read: async () => {
      if (tuple.fail) throw fetchFailed
      return { chainId: tuple.chainId, portal: PORTAL, token: TOKEN, underlying: tuple.underlying }
    },
  },
  oxideDeployment: {
    read: async () => ({
      deployment: {
        bridges: [
          {
            underlying: TOKEN,
            portal: PORTAL,
            tuple: { chainId: tuple.chainId, portal: PORTAL, token: TOKEN },
          },
          {
            underlying: ROW_TOKEN,
            portal: OTHER_PORTAL,
            tuple: { chainId: tuple.chainId, portal: OTHER_PORTAL, token: ROW_TOKEN },
          },
        ],
      },
    }),
  },
} as never
/** The page wallet: pending until a test boots it. */
const wallet = memoryStore<ServiceState<{ node: unknown }>>({ status: "pending" })

/** A page over a new registry; `sandbox`: the page runs on the sandbox L1. */
const page = (sandbox = false): { capacity: PortalCapacityRegistry } => ({
  capacity: depositCapacityRegistry(
    {
      l1Client: () => client as never,
      preBootNode: () => preBoot as never,
      sandbox,
      now: () => Date.now(),
    },
    wallet as never,
    queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
  ),
})
const key = (portal: string, chainId = CHAIN) => ({ chainId, portal, token: TOKEN } as never)

beforeEach(() => {
  wallet.set({ status: "pending" })
  reads.length = 0
  preBoot = makeNode()
  tuple.fail = false
  tuple.chainId = String(CHAIN)
  tuple.underlying = undefined
})

describe("depositCapacityStore", () => {
  it("gives every consumer the same store for a bucket, whatever the address casing", () => {
    const live = page()
    const store = depositCapacityStore(live, key(PORTAL))
    expect(depositCapacityStore(live, key(PORTAL.toLowerCase()))).toBe(store)
    expect(depositCapacityStore(live, key(OTHER_PORTAL))).not.toBe(store)
    expect(store.key).toEqual({ chainId: CHAIN, portal: PORTAL.toLowerCase(), token: TOKEN })
  })

  it("reads an explicit original portal through the page's client", async () => {
    const state = await depositCapacityStore(page(), key(OTHER_PORTAL)).refreshForSubmit()
    expect(state.status).toBe("fresh")
    expect(state.status === "fresh" && state.snapshot.availableAtomic).toBe(40n)
    expect(new Set(reads.map((r) => r.address.toLowerCase()))).toEqual(
      new Set([OTHER_PORTAL, TOKEN]),
    )
  })

  it("fails closed for a key on another chain, before any contract read", async () => {
    // The node reference follows another L1 chain than the key, so the read never starts.
    const state = await depositCapacityStore(page(), key(PORTAL, 1)).refreshForSubmit()
    expect(state.status).toBe("unavailable")
    expect(state.status === "unavailable" && state.error).toMatchObject({
      code: "deposit.capacityUnbounded",
      data: { reason: "chain-mismatch" },
    })
    expect(reads).toEqual([])

    // Without a reference (sandbox), the reader itself refuses the other chain.
    const sandbox = await depositCapacityStore(page(true), key(PORTAL, 1)).refreshForSubmit()
    expect(sandbox).toMatchObject({ status: "unsupported", reason: "chain-mismatch" })
    expect(reads).toEqual([])
  })

  it("turns the head-age checks off only on the sandbox", () => {
    expect(depositCapacityStore(page(), key(PORTAL)).policy.maxHeadAgeMs).toBe(60_000)
    expect(depositCapacityStore(page(true), key(PORTAL)).policy.maxHeadAgeMs).toBe(Infinity)
  })

  it("bounds reads with the pre-boot node, then with the node the wallet booted", async () => {
    const store = depositCapacityStore(page(), key(PORTAL))
    expect((await store.retry()).status).toBe("fresh")
    expect(preBoot.getSyncedL1Timestamp).toHaveBeenCalled()

    const booted = makeNode()
    wallet.set({ status: "ready", value: { node: booted } })
    expect((await store.retry()).status).toBe("fresh")
    expect(booted.getSyncedL1Timestamp).toHaveBeenCalled()
  })
})

describe("activeCapacityKey", () => {
  it("keys new funding by the active deployment's portal and token", async () => {
    await expect(activeCapacityKey({ chain })).resolves.toEqual({
      chainId: CHAIN,
      portal: PORTAL.toLowerCase(),
      token: TOKEN,
    })
  })

  it("keys the pinned bridge by its row token where the user's token differs", async () => {
    tuple.underlying = ROW_TOKEN
    await expect(activeCapacityKey({ chain })).resolves.toMatchObject({ token: ROW_TOKEN })
  })

  it("keys new funding of a row by that row's portal and token", async () => {
    await expect(activeCapacityKey({ chain }, ROW_TOKEN)).resolves.toEqual({
      chainId: CHAIN,
      portal: OTHER_PORTAL.toLowerCase(),
      token: ROW_TOKEN,
    })
    const unknown = `0x${"44".repeat(20)}`
    await expect(activeCapacityKey({ chain }, unknown)).rejects.toThrow(unknown)
  })

  it("rejects the active key when the manifest cannot be loaded or has no chain, and recovers on the next call", async () => {
    tuple.fail = true
    await expect(activeCapacityKey({ chain })).rejects.toBe(fetchFailed)
    tuple.fail = false
    tuple.chainId = undefined
    await expect(activeCapacityKey({ chain })).rejects.toThrow(/chainId/)
    tuple.chainId = String(CHAIN)
    await expect(activeCapacityKey({ chain })).resolves.toMatchObject({ chainId: CHAIN })
  })
})
