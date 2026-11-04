import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import type { PersistedRotationVerdict, SpendShape } from "@obsidion/sdk"
import { vi } from "vitest"
import type {
  FundingRow,
  RotationFlowDeps,
  SweepSeen,
} from "../../src/core/rotation/backupRotationFlow"
import { BackupRotationStore } from "../../src/core/storages/BackupRotationStore"
import { InMemoryStorageAdapter } from "./InMemoryStorageAdapter"
import { word } from "./backupRotation"

export const VERIFIED = { verdict: "verified" } as unknown as PersistedRotationVerdict
export const DAI = 10n ** 18n
export const receipt = (status: TxStatus, reverted = false, block = 9) => ({
  status,
  executionResult: reverted ? TxExecutionResult.REVERTED : TxExecutionResult.SUCCESS,
  blockNumber: block,
  blockHash: `0xb${block}`,
})

export interface World {
  clock: { t: number }
  receipts: Map<string, ReturnType<typeof receipt>>
  finalizedAt: number
  rows: Map<string, FundingRow>
  balance: bigint
  sweep?: SweepSeen
  recovery?: `0x${string}`
  final: boolean
  releaseFinal: boolean
  shape: SpendShape
  hashes: number
  /** The open paylinks the one-key account made. */
  links: string[]
  refundable: Record<string, "now" | "later" | "spending" | "spent">
}

export function harness(over: Partial<World> = {}) {
  const world: World = {
    clock: { t: 2000 },
    receipts: new Map(),
    finalizedAt: 0,
    rows: new Map(),
    balance: 0n,
    final: true,
    releaseFinal: true,
    shape: { notes: [3n * DAI], depositTotal: 0n, balance: 3n * DAI },
    hashes: 0,
    links: [],
    refundable: {},
    ...over,
  }
  const storage = new InMemoryStorageAdapter()
  const store = new BackupRotationStore(storage)
  let minted = 1
  const nextHash = () => word(0x100 + ++world.hashes)
  const deps: RotationFlowDeps = {
    store,
    now: () => world.clock.t,
    mintAttemptId: () => `attempt-${++minted}`,
    activeSince: 1000,
    session: "life-1",
    verify: vi.fn(async () => VERIFIED),
    fundability: vi.fn(async () => "fundable" as const),
    route: vi.fn(async () => "ok" as const),
    l1: {
      finalizedBlock: vi.fn(async () => ({ number: 100, hash: word(0xf1) })),
      isFinal: vi.fn(async () => world.final),
      sipaBalance: vi.fn(async () => world.balance),
      sweep: vi.fn(async () => world.sweep),
      recovery: vi.fn(async () => world.recovery),
      releaseFinal: vi.fn(async () => world.releaseFinal),
    },
    node: {
      getTxReceipt: vi.fn(async (hash: string) => {
        const r = world.receipts.get(hash)
        if (r === undefined) return receipt(TxStatus.DROPPED)
        return r
      }),
      finalizedTimestampMs: vi.fn(async () => world.finalizedAt),
    },
    tracker: {
      row: vi.fn(async (localId: string) => world.rows.get(localId)),
      stamp: vi.fn(async () => undefined),
    },
    sign: vi.fn(async () => "0x26" as const),
    publish: vi.fn(async () => undefined),
    republish: vi.fn(async () => undefined),
    fund: vi.fn(async (_r, _f, onTxHash) => {
      const hash = nextHash()
      world.receipts.set(hash, receipt(TxStatus.PENDING))
      await onTxHash(hash, { expiresAtMs: 5000 })
    }),
    reroot: vi.fn(async () => ({ switched: true, rebound: true })),
    move: {
      tokens: vi.fn(async () => ["tok"]),
      shape: vi.fn(async () => world.shape),
      deposits: vi.fn(async () => ({ kind: "exact" as const, amounts: [] })),
      cap: vi.fn(async () => 2n * DAI),
      usesLeft: vi.fn(async () => true),
      send: vi.fn(async (_t: string, _a: bigint, onTxHash) => {
        const hash = nextHash()
        world.receipts.set(hash, receipt(TxStatus.PENDING))
        await onTxHash(hash, { expiresAtMs: 5000 })
      }),
      links: vi.fn(async () => world.links),
      refundable: vi.fn(async (link: string) => world.refundable[link] ?? "now"),
      refund: vi.fn(async (_l: string, onTxHash) => {
        const hash = nextHash()
        world.receipts.set(hash, receipt(TxStatus.PENDING))
        await onTxHash(hash, { expiresAtMs: 5000 })
      }),
      declined: vi.fn(
        (err: unknown) => err instanceof DOMException && err.name === "NotAllowedError",
      ),
    },
  }
  return { deps, world, store, storage }
}
