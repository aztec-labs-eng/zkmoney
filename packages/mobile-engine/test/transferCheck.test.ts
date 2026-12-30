import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { AppTaggingSecret, AppTaggingSecretKind, SiloedTag } from "@aztec-labs/stdlib/logs"
import { exportTransferChecks, type TransferCheckDeps } from "../src/app/transferCheck"
import { NO_SAVINGS } from "@obsidion/front-core/headless"
import type { ActivityItem } from "../src/protocol"

describe("exportTransferChecks", () => {
  const originalWindow = globalThis.window
  const posted: Array<{ kind: string; body?: string }> = []

  beforeEach(() => {
    vi.useFakeTimers()
    posted.length = 0
    ;(globalThis as unknown as { window: unknown }).window = {
      webkit: {
        messageHandlers: {
          zkmEngine: {
            postMessage: async (msg: { kind: string; body?: string }) => {
              posted.push(msg)
              return null
            },
          },
        },
      },
    }
  })

  afterEach(() => {
    vi.useRealTimers()
    if (originalWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window
    } else {
      globalThis.window = originalWindow
    }
  })

  function makeDeps(overrides: Partial<TransferCheckDeps> = {}): {
    deps: TransferCheckDeps
    token: AztecAddress
  } {
    const token = new AztecAddress(new Fr(0x1234n))
    const recipient = new AztecAddress(new Fr(0x5678n))
    const mainPortal = "0x1111111111111111111111111111111111111111" as const
    const foreignPortal = "0x2222222222222222222222222222222222222222" as const
    const deps: TransferCheckDeps = {
      account: {
        getAddress: () => recipient,
        getEncryptionSecret: async () => new Fr(0x99n),
      } as unknown as TransferCheckDeps["account"],
      token,
      node: {
        getPrivateLogsByTags: async ({ tags }: { tags: unknown[] }) => tags.map(() => []),
      } as unknown as TransferCheckDeps["node"],
      pxe: {
        getSyncedBlockHeader: async () => ({ globalVariables: { blockNumber: 42 } }),
      } as unknown as TransferCheckDeps["pxe"],
      nodeUrl: "https://node.example",
      decimals: 6,
      contacts: async () => [],
      l1Url: "https://l1.example",
      l1Head: async () => 1_000n,
      deployment: async () =>
        ({
          pinned: { portal: mainPortal },
          deployment: { bridges: [{ portal: mainPortal }] },
        } as unknown as Awaited<ReturnType<TransferCheckDeps["deployment"]>>),
      deposits: async () => [
        {
          sipaAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          recipientL2Address: recipient.toString(),
          messageSecret: "0x01",
          recipientHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          recoveryAddress: "0xcccccccccccccccccccccccccccccccccccccccc",
          l1ChainId: 1,
          amountAtomic: "0",
          tokenSymbol: "USDC",
          phase: "claimed",
          startTime: 0,
          rescanFrom: "900",
          sweeps: [
            {
              inboxIndex: "1",
              sweepTxHash: "0x10",
              netAmount: "100",
              messageKey: "0x00000000000000000000000000000000000000000000000000000000000000aa",
            },
          ],
          pendingSweeps: [
            {
              inboxIndex: "2",
              amount: "200",
              messageKey: "0x00000000000000000000000000000000000000000000000000000000000000bb",
              blockNumber: "995",
              sweepTxHash: "0x20",
              portal: mainPortal,
            },
            {
              inboxIndex: "3",
              amount: "300",
              messageKey: "0x00000000000000000000000000000000000000000000000000000000000000cc",
              blockNumber: "996",
              sweepTxHash: "0x30",
              portal: foreignPortal,
            },
            {
              inboxIndex: "4",
              amount: "400",
              messageKey: "0x00000000000000000000000000000000000000000000000000000000000000dd",
              blockNumber: "997",
              sweepTxHash: "0x40",
              portal: mainPortal,
              spent: true,
            },
          ],
        },
      ],
      withdrawals: async () => [],
      moves: async () => [],
      activity: () => [],
      savings: () => NO_SAVINGS.get(),
      now: () => 0,
      computeTag: async (preTag) => new SiloedTag(new Fr(BigInt(preTag.index + 1))),
      ...overrides,
    }
    return { deps, token }
  }

  it("overlaps l1FromBlock, exports knownDepositKeys, and retains last L1 inputs on failure", async () => {
    let failL1 = false
    const { deps, token } = makeDeps({
      l1Head: async () => {
        if (failL1) throw new Error("L1 RPC down")
        return 1_000n
      },
    })
    const stop = exportTransferChecks(deps)
    try {
      const secret = new AppTaggingSecret(new Fr(7n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(posted).toHaveLength(1)
      const first = JSON.parse(posted[0]!.body!) as Record<string, unknown>
      expect(first.l1Url).toBe("https://l1.example")
      // Honors rescanFrom (900) when lower than head + 1 - 64 (937).
      expect(first.l1FromBlock).toBe(900)
      expect(first.pendingDeposits).toEqual([
        {
          messageKey: "0x00000000000000000000000000000000000000000000000000000000000000bb",
          amount: "200",
        },
      ])
      expect(first.knownDepositKeys).toEqual([
        "0x00000000000000000000000000000000000000000000000000000000000000aa",
        "0x00000000000000000000000000000000000000000000000000000000000000dd",
      ])

      // Transient L1 failure on the next export keeps the last good L1 inputs instead of clearing them.
      failL1 = true
      await SiloedTag.compute({ extendedSecret: secret, index: 1 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(posted).toHaveLength(2)
      const second = JSON.parse(posted[1]!.body!) as Record<string, unknown>
      expect(second.l1Url).toBe("https://l1.example")
      expect(second.l1FromBlock).toBe(900)
      expect(second.pendingDeposits).toEqual(first.pendingDeposits)
      expect(second.knownDepositKeys).toEqual(first.knownDepositKeys)
    } finally {
      stop()
    }
  })

  it("uses the 64-block overlap when no rescanFrom is set", async () => {
    const { deps, token } = makeDeps({ deposits: async () => [] })
    const stop = exportTransferChecks(deps)
    try {
      const secret = new AppTaggingSecret(new Fr(8n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(posted).toHaveLength(1)
      const bundle = JSON.parse(posted[0]!.body!) as Record<string, unknown>
      expect(bundle.l1FromBlock).toBe(937)
      expect(bundle.knownDepositKeys).toEqual([])
    } finally {
      stop()
    }
  })

  it("loads persisted L1 inputs when the first read after reopening fails, then retries", async () => {
    let saved: string | undefined
    const lastL1Store = {
      get: async () => saved,
      set: async (value: string) => {
        saved = value
      },
    }

    // Session 1: succeeds and persists L1 inputs.
    const { deps: deps1, token } = makeDeps({ lastL1Store })
    const stop1 = exportTransferChecks(deps1)
    try {
      const secret = new AppTaggingSecret(new Fr(9n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(posted).toHaveLength(1)
      expect(saved).toBeDefined()
    } finally {
      stop1()
    }

    // Session 2 (reopen): first L1 read fails; falls back to persisted L1 inputs, then retries.
    posted.length = 0
    let failL1 = true
    const { deps: deps2 } = makeDeps({
      lastL1Store,
      l1Head: async () => {
        if (failL1) throw new Error("L1 RPC down on reopen")
        return 1_200n
      },
      deposits: async () => [],
    })
    const stop2 = exportTransferChecks(deps2)
    try {
      const secret = new AppTaggingSecret(new Fr(9n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 1 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(posted).toHaveLength(1)
      const fallback = JSON.parse(posted[0]!.body!) as Record<string, unknown>
      expect(fallback.l1Url).toBe("https://l1.example")
      expect(fallback.l1FromBlock).toBe(900)

      // L1 recovers; retry timer fires automatically without needing another PXE sync.
      failL1 = false
      await vi.advanceTimersByTimeAsync(10_000)

      expect(posted).toHaveLength(2)
      const recovered = JSON.parse(posted[1]!.body!) as Record<string, unknown>
      expect(recovered.l1Url).toBe("https://l1.example")
      expect(recovered.l1FromBlock).toBe(1_137)
    } finally {
      stop2()
    }
  })

  it("backs off L1 retries without reposting an unchanged bundle while L1 stays down", async () => {
    let l1Calls = 0
    let failL1 = true
    const { deps, token } = makeDeps({
      l1Head: async () => {
        l1Calls += 1
        if (failL1) throw new Error("L1 offline")
        return 2_000n
      },
      deposits: async () => [],
    })
    const stop = exportTransferChecks(deps)
    try {
      const secret = new AppTaggingSecret(new Fr(10n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)

      // First export posts L2-only bundle and schedules retry at 10s.
      expect(posted).toHaveLength(1)
      expect(l1Calls).toBe(1)

      // 10s retry fails: next delay backs off to 20s and does not repost the unchanged bundle.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(l1Calls).toBe(2)
      expect(posted).toHaveLength(1)

      // Another 10s passes: still waiting on the 20s backoff.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(l1Calls).toBe(2)
      expect(posted).toHaveLength(1)

      // Remaining 10s completes the 20s backoff; L1 recovers and posts the fresh bundle.
      failL1 = false
      await vi.advanceTimersByTimeAsync(10_000)
      expect(l1Calls).toBe(3)
      expect(posted).toHaveLength(2)
      const recovered = JSON.parse(posted[1]!.body!) as Record<string, unknown>
      expect(recovered.l1FromBlock).toBe(1_937)
    } finally {
      stop()
    }
  })

  it("clamps rescanFrom older than 10,000 blocks to the 10,000-block floor", async () => {
    const { deps, token } = makeDeps({
      l1Head: async () => 20_000n,
      deposits: async () => [
        {
          sipaAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          recipientL2Address: new AztecAddress(new Fr(0x5678n)).toString(),
          messageSecret: "0x01",
          recipientHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          recoveryAddress: "0xcccccccccccccccccccccccccccccccccccccccc",
          l1ChainId: 1,
          amountAtomic: "0",
          tokenSymbol: "USDC",
          phase: "claimed",
          startTime: 0,
          rescanFrom: "100",
        },
      ],
    })
    const stop = exportTransferChecks(deps)
    try {
      const secret = new AppTaggingSecret(new Fr(11n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(posted).toHaveLength(1)
      const bundle = JSON.parse(posted[0]!.body!) as Record<string, unknown>
      expect(bundle.l1FromBlock).toBe(10_001)
    } finally {
      stop()
    }
  })

  it("exports the last day's payments and the Savings shares held for the daily digest", async () => {
    const day = 86_400_000
    const now = 10 * day
    const row = (fields: Partial<ActivityItem> & Record<string, unknown>) =>
      ({ id: "x", pending: false, title: "", amount: "", ...fields } as unknown as ActivityItem)
    const line = (vault: string, shares: bigint | undefined) => ({
      line: { held: { underlying: vault } },
      position: shares === undefined ? null : { shares, shareDecimals: 18, assetDecimals: 6 },
    })
    const deposit = (fields: Record<string, unknown>) =>
      ({ startTime: 0, ...fields } as unknown as Awaited<
        ReturnType<TransferCheckDeps["deposits"]>
      >[number])
    const { deps, token } = makeDeps({
      now: () => now,
      activity: () => [
        row({ kind: "transfer", state: "success", ts: now - 1, direction: "in" }),
        row({ kind: "withdrawal", state: "pending", pending: true, ts: now - 2, direction: "out" }),
        row({ kind: "withdrawal", state: "success", ts: now - day, direction: "out" }),
        row({ kind: "transfer", state: "failed", ts: now - 1, direction: "out" }),
        row({ kind: "transfer", state: "pending", pending: true, ts: now - 1, direction: "in" }),
        row({ kind: "savingsMove", ts: now - 1, direction: "out" }),
        row({ kind: "request", ts: now - 1, direction: "in" }),
        row({ kind: "deposit", ts: now - 1, direction: "in" }),
      ],
      deposits: async () => [
        deposit({ phase: "claimed", endTime: now - 3 }),
        // A re-used address: each sweep at its own block.
        deposit({
          phase: "claimed",
          endTime: now - 1,
          sweeps: [{ settledAt: now - 4 }, { settledAt: now - 5 }],
        }),
        deposit({ phase: "claimed", endTime: now - 3, direct: {} }),
        deposit({ phase: "claimed", endTime: now - 3, intent: "registration" }),
        deposit({ phase: "failed", endTime: now - 3 }),
      ],
      savings: () =>
        ({
          ...NO_SAVINGS.get(),
          lines: [line("0xa", 5n), line("0xb", 0n), line("0xc", undefined)],
        } as unknown as ReturnType<TransferCheckDeps["savings"]>),
    })
    const stop = exportTransferChecks(deps)
    try {
      const secret = new AppTaggingSecret(new Fr(13n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)

      const { digest } = JSON.parse(posted[0]!.body!) as { digest: Record<string, unknown> }
      expect(digest.activity).toEqual([
        { ts: now - 1, direction: "in" },
        { ts: now - 2, direction: "out" },
        { ts: now - 3, direction: "in" },
        { ts: now - 4, direction: "in" },
        { ts: now - 5, direction: "in" },
      ])
      expect(digest.savings).toEqual([
        { vault: "0xa", shares: "5", shareDecimals: 18, assetDecimals: 6 },
        { vault: "0xb", shares: "0", shareDecimals: 18, assetDecimals: 6 },
      ])
    } finally {
      stop()
    }
  })
  it("still exports the bundle, without a digest, when the digest's reads fail", async () => {
    const { deps, token } = makeDeps({
      activity: () => {
        throw new Error("feed not open")
      },
    })
    const stop = exportTransferChecks(deps)
    try {
      const secret = new AppTaggingSecret(new Fr(14n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(posted).toHaveLength(1)
      const bundle = JSON.parse(posted[0]!.body!) as Record<string, unknown>
      expect(bundle.digest).toBeUndefined()
      expect(bundle.l1FromBlock).toBeDefined()
    } finally {
      stop()
    }
  })
})
