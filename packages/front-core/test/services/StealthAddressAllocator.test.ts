/**
 * StealthAddressAllocator — odd-nonce on-chain usage scan.
 *
 * `@obsidion/sdk`'s `deriveStealthDepositAddress` is mocked to a deterministic
 * fake (address encodes the nonce) so these tests isolate the SCAN/HINT logic —
 * the real derivation's byte-parity is pinned by l1-bridge's parity suites.
 */

import { describe, it, expect, vi, beforeEach } from "vitest"

// Fake derivation: depositAddress encodes the nonce as the low bytes, so a probe
// can be keyed on "which nonces are used" without real crypto.
vi.mock("@obsidion/sdk", () => ({
  deriveStealthDepositAddress: (input: { nonce: bigint }) => ({
    depositAddress: `0x${input.nonce.toString(16).padStart(40, "0")}`,
    salt: `0x${"00".repeat(32)}`,
    recipientHash: `0x${"00".repeat(32)}`,
    refundAddress: `0x${"00".repeat(20)}`,
    ephemeralPublicKey: `0x${"00".repeat(33)}`,
    sharedSecret: 0n,
  }),
}))

import {
  StealthAddressAllocator,
  StealthAllocationLookaheadError,
  createViemAddressUsageProbe,
  createStorageNonceHintStore,
  type L1AddressUsageProbe,
  type StealthDerivationConfig,
  type StealthUserKeys,
} from "../../src/core/services/StealthAddressAllocator"
import type { IStorageAdapter } from "../../src/core/storages/adapter"

// ── Fixtures ─────────────────────────────────────────────────────────────────

const TAG = "alice"
const USER_KEYS: StealthUserKeys = {
  spendingPublicKey: `0x02${"11".repeat(32)}`,
  l2Address: `0x${"22".repeat(32)}`,
  viewingKeyNodeXpriv: "xprv-test",
  refundBasePublicKey: `0x03${"33".repeat(32)}`,
}
const CONFIG: StealthDerivationConfig = {
  factory: `0x${"fa".repeat(20)}`,
  token: `0x${"70".repeat(20)}`,
  portal: `0x${"b0".repeat(20)}`,
  chainId: 11155111n,
  bytecode: "0x60016002",
}

/** depositAddress for a nonce under the mocked derivation. */
function addrFor(nonce: bigint): string {
  return `0x${nonce.toString(16).padStart(40, "0")}`
}

function fakeStorage(): IStorageAdapter {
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

/** Probe that reports a fixed set of nonces as used. */
function probeUsing(usedNonces: bigint[]): { probe: L1AddressUsageProbe; calls: string[] } {
  const used = new Set(usedNonces.map(addrFor))
  const calls: string[] = []
  return {
    calls,
    probe: {
      isUsed: async (address) => {
        calls.push(address)
        return used.has(address)
      },
    },
  }
}

let storage: IStorageAdapter

beforeEach(() => {
  storage = fakeStorage()
})

function makeAllocator(probe: L1AddressUsageProbe, lookaheadCap?: number) {
  return new StealthAddressAllocator({
    probe,
    config: CONFIG,
    hintStore: createStorageNonceHintStore(storage),
    lookaheadCap,
  })
}

// ── Scan / hint logic ────────────────────────────────────────────────────────

describe("StealthAddressAllocator.allocate", () => {
  it("returns the first unused odd nonce (1,3 used → 5)", async () => {
    const { probe } = probeUsing([1n, 3n])
    const result = await makeAllocator(probe).allocate(TAG, USER_KEYS)

    expect(result.nonce).toBe(5n)
    expect(result.derivation.depositAddress).toBe(addrFor(5n))
  })

  it("persists the chosen nonce as the hint on success", async () => {
    const { probe } = probeUsing([1n, 3n])
    await makeAllocator(probe).allocate(TAG, USER_KEYS)

    expect(await createStorageNonceHintStore(storage).get(TAG)).toBe(5n)
  })

  it("recovers on reinstall: no stored hint, scans from 1 (1,3 used → 5)", async () => {
    // storage is empty (fresh) — no hint persisted.
    const { probe, calls } = probeUsing([1n, 3n])
    const result = await makeAllocator(probe).allocate(TAG, USER_KEYS)

    expect(result.nonce).toBe(5n)
    expect(calls).toEqual([addrFor(1n), addrFor(3n), addrFor(5n)])
  })

  it("only ever probes ODD nonces", async () => {
    const { probe, calls } = probeUsing([1n, 3n, 5n, 7n])
    await makeAllocator(probe).allocate(TAG, USER_KEYS).catch(() => {})

    for (const addr of calls) {
      const nonce = BigInt(addr)
      expect(nonce % 2n).toBe(1n)
    }
  })

  it("re-returns a shown-but-unfunded address without advancing (R6)", async () => {
    // Hint already at 5, and 5 is still unused (shown but not funded).
    await createStorageNonceHintStore(storage).set(TAG, 5n)
    const { probe, calls } = probeUsing([])
    const result = await makeAllocator(probe).allocate(TAG, USER_KEYS)

    expect(result.nonce).toBe(5n)
    expect(calls).toEqual([addrFor(5n)]) // probed only 5, did not advance
  })

  it("coerces an even hint to the next odd nonce", async () => {
    await createStorageNonceHintStore(storage).set(TAG, 4n)
    const { probe, calls } = probeUsing([])
    const result = await makeAllocator(probe).allocate(TAG, USER_KEYS)

    expect(result.nonce).toBe(5n)
    expect(calls[0]).toBe(addrFor(5n))
  })

  it("fails closed on RPC error mid-scan and does not advance the hint", async () => {
    const probe: L1AddressUsageProbe = {
      isUsed: async () => {
        throw new Error("RPC down")
      },
    }
    await expect(makeAllocator(probe).allocate(TAG, USER_KEYS)).rejects.toThrow("RPC down")
    // Hint untouched — a transient failure must not burn or skip a nonce.
    expect(await createStorageNonceHintStore(storage).get(TAG)).toBeNull()
  })

  it("throws a retriable lookahead error when the cap is exceeded", async () => {
    const { probe, calls } = probeUsing([1n, 3n, 5n]) // all probed nonces used
    await expect(makeAllocator(probe, 3).allocate(TAG, USER_KEYS)).rejects.toBeInstanceOf(
      StealthAllocationLookaheadError,
    )
    expect(calls).toHaveLength(3) // probed 1,3,5 then gave up
    // Resumable lookahead: the frontier (last-probed 5, +2 → 7) is persisted so a
    // retry does NOT restart at 1 and re-probe the same used nonces forever.
    expect(await createStorageNonceHintStore(storage).get(TAG)).toBe(7n)
  })

  it("resumes from the persisted frontier across calls instead of restarting at 1", async () => {
    // 1,3,5 used, 7 free; cap=3 means a single call cannot reach 7 starting from 1.
    const { probe, calls } = probeUsing([1n, 3n, 5n])
    const allocator = makeAllocator(probe, 3)

    // First call exhausts the window (1,3,5) and persists the frontier (7).
    await expect(allocator.allocate(TAG, USER_KEYS)).rejects.toBeInstanceOf(
      StealthAllocationLookaheadError,
    )
    // Second call resumes at 7 and returns it — the reinstall dead-end is gone.
    const result = await allocator.allocate(TAG, USER_KEYS)
    expect(result.nonce).toBe(7n)
    expect(calls).toEqual([addrFor(1n), addrFor(3n), addrFor(5n), addrFor(7n)])
  })
})

// ── viem-backed probe ────────────────────────────────────────────────────────

describe("createViemAddressUsageProbe", () => {
  const TOKEN = CONFIG.token
  const ADDR = `0x${"ab".repeat(20)}` as `0x${string}`

  it("reports used when the address has contract code (skips balance check)", async () => {
    const readContract = vi.fn()
    const client = {
      getCode: vi.fn().mockResolvedValue("0x6080604052"),
      readContract,
    }
    const probe = createViemAddressUsageProbe(client as never, TOKEN)
    expect(await probe.isUsed(ADDR)).toBe(true)
    expect(readContract).not.toHaveBeenCalled()
  })

  it("reports used when there is no code but a positive ERC20 balance", async () => {
    const client = {
      getCode: vi.fn().mockResolvedValue(undefined),
      readContract: vi.fn().mockResolvedValue(5n),
    }
    const probe = createViemAddressUsageProbe(client as never, TOKEN)
    expect(await probe.isUsed(ADDR)).toBe(true)
  })

  it("reports unused when there is no code and zero balance", async () => {
    const client = {
      getCode: vi.fn().mockResolvedValue("0x"),
      readContract: vi.fn().mockResolvedValue(0n),
    }
    const probe = createViemAddressUsageProbe(client as never, TOKEN)
    expect(await probe.isUsed(ADDR)).toBe(false)
  })

  it("propagates an RPC error (fails closed)", async () => {
    const client = {
      getCode: vi.fn().mockRejectedValue(new Error("boom")),
      readContract: vi.fn(),
    }
    const probe = createViemAddressUsageProbe(client as never, TOKEN)
    await expect(probe.isUsed(ADDR)).rejects.toThrow("boom")
  })
})
