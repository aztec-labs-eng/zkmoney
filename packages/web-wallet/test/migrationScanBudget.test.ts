import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  toEventSelector,
  toHex,
  type PublicClient,
} from "viem"
import { sepolia } from "viem/chains"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { HistoricResidualSummary } from "../src/features/migration/historicResiduals"

const HEAD = 25_000n
const CHUNK = 10_000n
const CHUNKS_FROM_GENESIS = Number((HEAD + CHUNK) / CHUNK)

interface LogRange {
  address: string
  fromBlock: string
  toBlock: string
}

interface CountingClient {
  client: PublicClient
  calls: Record<string, number>
  getLogs: LogRange[]
}

interface Chain {
  sweeps: { address: string; block: bigint }[]
}

const SWEEP_TOPIC = toEventSelector("Sweep(uint256,uint256)")

function sweepLog(address: string, block: bigint) {
  return {
    address,
    topics: [SWEEP_TOPIC],
    data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [7n, 100n]),
    blockNumber: toHex(block),
    blockHash: "0x" + "1".repeat(64),
    transactionHash: "0x" + "2".repeat(64),
    transactionIndex: "0x0",
    logIndex: "0x0",
    removed: false,
  }
}

function countingClient(chain: Chain): CountingClient {
  const calls: Record<string, number> = {}
  const getLogs: LogRange[] = []
  const transport = custom({
    async request({ method, params }: { method: string; params?: unknown }) {
      calls[method] = (calls[method] ?? 0) + 1
      if (method === "eth_chainId") return toHex(sepolia.id)
      if (method === "eth_blockNumber") return toHex(HEAD)
      if (method === "eth_call") return "0x" + "0".repeat(64)
      if (method === "eth_getLogs") {
        const [filter] = params as [LogRange]
        getLogs.push({
          address: filter.address,
          fromBlock: filter.fromBlock,
          toBlock: filter.toBlock,
        })
        return chain.sweeps
          .filter(
            (s) =>
              s.address.toLowerCase() === filter.address.toLowerCase() &&
              s.block >= BigInt(filter.fromBlock) &&
              s.block <= BigInt(filter.toBlock),
          )
          .map((s) => sweepLog(s.address, s.block))
      }
      throw new Error(`unmocked JSON-RPC method ${method}`)
    },
  })
  return {
    client: createPublicClient({ chain: sepolia, transport }) as PublicClient,
    calls,
    getLogs,
  }
}

const h = vi.hoisted(() => ({
  detect: vi.fn(),
  sources: vi.fn(),
  active: { current: null as unknown },
}))

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  PendingPaylinkMigrationService: class {
    reconcile = async () => []
    recordPending = async () => undefined
  },
  PendingPaylinkMigrationStore: { get: () => ({}) },
  AppNotificationStore: { get: () => ({}) },
  TransactionStorage: { get: () => ({ getTransactions: async () => [] }) },
  WithdrawalStorage: { get: () => ({ load: async () => {}, list: () => [] }) },
  deriveStealthKey: () => ({ publicKey: "pk" }),
  deriveRefundableSipaSources: h.sources,
  setupSipaDiscovery: async () => ({ broadcaster: "0x" + "bb".repeat(20) }),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  IntraRollupMigrationService: { detectHistoricDeployments: h.detect },
  getSipaBroadcasterArtifact: async () => ({}),
  fetchSipaNotes: async () => [],
  isSipaDepositClaimed: async () => false,
  readDepositSIPAImplementation: async () => "0x" + "dd".repeat(20),
  readDepositMessageKey: async () => ({ toString: () => "0x" + "ab".repeat(32) }),
  SIPABroadcasterContract: { at: () => ({}) },
  TokenService: { create: async () => ({ getBalance: async () => 0n }) },
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({
    oxideProfile: {
      manifestUrl: "https://manifest.example/staging.v4.json",
      portal: "0x" + "01".repeat(20),
    },
    network: "sandbox",
    l1ChainId: 11155111,
  }),
}))
vi.mock("../src/config/oxideTuple", () => ({
  l1PublicClient: () => (h.active.current as CountingClient).client,
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => "0x01" }),
}))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/features/paylink/chainTime", () => ({
  latestChainSeconds: async () => 1_700_000_000,
}))

const { probeAccountResiduals } = await import("../src/features/migration/probeAccountResiduals")

const tuple = (n: number): OxideEnvTuple =>
  ({
    version: `v${n}`,
    gitSha: "",
    timestamp: `2026-08-1${n}T00:00:00.000Z`,
    portal: "0x" + n.toString(16).padStart(40, "0"),
    token: "0x" + "cc".repeat(20),
    l2Token: "0x" + n.toString(16).padStart(64, "0"),
    enclaveUrl: "http://tee.example.test/rpc",
    pcr0: "",
    rollupVersion: "7",
  } as OxideEnvTuple)

const current = tuple(9)
const wallet = { node: {}, pxe: {} } as never
const account = {
  getAddress: () => ({ toString: () => "0x" + "ee".repeat(32) }),
  makeDepositSpendMetadataResolver: async () => async () => ({ masterNullifierHidingKey: 1 }),
} as never

function sourcesOf(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    sipaAddress: "0x" + (i + 0x100).toString(16).padStart(40, "0"),
    recipientL2Address: "0x" + "ee".repeat(32),
    messageSecret: "0x01",
    origin: "broadcaster-note" as const,
  }))
}

interface BudgetRow {
  condition: string
  historic: number
  sources: number
  calls: Record<string, number>
  firstGetLogs?: LogRange
  lastGetLogs?: LogRange
}

const rows: BudgetRow[] = []

async function boot(
  condition: string,
  historic: OxideEnvTuple[],
  sources: number,
  chain: Chain = { sweeps: [] },
): Promise<{ l1: CountingClient; residuals: HistoricResidualSummary[] }> {
  const l1 = countingClient(chain)
  h.active.current = l1
  h.detect.mockResolvedValue({ current, historic })
  h.sources.mockImplementation(async () => sourcesOf(sources))
  const found = await probeAccountResiduals(wallet, account)
  rows.push({
    condition,
    historic: historic.length,
    sources,
    calls: l1.calls,
    firstGetLogs: l1.getLogs[0],
    lastGetLogs: l1.getLogs.at(-1),
  })
  return { l1, residuals: found?.residuals ?? [] }
}

beforeEach(() => {
  vi.clearAllMocks()
})

const ARTIFACT = "test-artifacts/migration-scan-budget.json"

beforeAll(() => {
  rmSync(ARTIFACT, { force: true })
})

describe("migration sweep-scan budget of one wallet boot", () => {
  it("no historic entry: no L1 call", async () => {
    const { l1 } = await boot("no-historic", [], 0)
    expect(l1.calls).toEqual({})
  })

  it("one historic entry, 0 sources: one eth_blockNumber and no eth_getLogs", async () => {
    const { l1 } = await boot("historic-1-sources-0", [tuple(1)], 0)
    expect(l1.calls).toEqual({ eth_blockNumber: 1 })
  })

  it.each([1, 5, 20])(
    "one historic entry, %i sources: chunks from genesis per source",
    async (sources) => {
      const { l1 } = await boot(`historic-1-sources-${sources}`, [tuple(1)], sources)
      expect(l1.calls.eth_getLogs).toBe(sources * CHUNKS_FROM_GENESIS)
      expect(l1.calls.eth_call).toBe(sources)
      expect(l1.getLogs[0]).toMatchObject({ fromBlock: "0x0", toBlock: toHex(CHUNK - 1n) })
      expect(l1.getLogs.at(-1)).toMatchObject({ toBlock: toHex(HEAD) })
    },
  )

  it("two historic entries, 5 sources each: both walk from genesis", async () => {
    const { l1 } = await boot("historic-2-sources-5", [tuple(1), tuple(2)], 5)
    expect(l1.calls.eth_getLogs).toBe(2 * 5 * CHUNKS_FROM_GENESIS)
    expect(
      l1.getLogs.every((r) => r.fromBlock === "0x0" || BigInt(r.fromBlock) % CHUNK === 0n),
    ).toBe(true)
  })

  it("after migration, notes still present: the scan costs the same as before", async () => {
    const { l1 } = await boot("drained-sources-5", [tuple(1)], 5)
    expect(l1.calls.eth_getLogs).toBe(5 * CHUNKS_FROM_GENESIS)
  })

  it("second boot in the same session: nothing is persisted, the cost repeats", async () => {
    const first = await boot("second-boot-a-sources-5", [tuple(1)], 5)
    const second = await boot("second-boot-b-sources-5", [tuple(1)], 5)
    expect(second.l1.calls).toEqual(first.l1.calls)
  })

  it("a sweep at block 12 000 on the first source is found and reported as swept", async () => {
    const { residuals } = await boot("sweep-at-12000-sources-1", [tuple(1)], 1, {
      sweeps: [{ address: sourcesOf(1)[0]!.sipaAddress, block: 12_000n }],
    })
    expect(residuals).toHaveLength(1)
    expect(residuals[0]).toMatchObject({ sweptDeposits: 1, hasResiduals: true })
  })

  it("writes the budget artifact once every condition has run", () => {
    expect(rows).toHaveLength(10)
    mkdirSync("test-artifacts", { recursive: true })
    writeFileSync(
      ARTIFACT,
      JSON.stringify(
        {
          scope:
            "probeAccountResiduals sweep scan: eth_blockNumber, balanceOf eth_call, Sweep eth_getLogs",
          outside: [
            "setupSipaDiscovery: one eth_getLogs over the AccountMetadataRegistry plus one eth_call per operator, per historic tuple",
            "readDepositSIPAImplementation: one eth_call per SIPA factory",
            "readDepositMessageKey: one eth_getTransactionReceipt per sweep found",
          ],
          head: HEAD.toString(),
          chunkBlocks: CHUNK.toString(),
          rows,
        },
        null,
        2,
      ),
    )
  })
})
