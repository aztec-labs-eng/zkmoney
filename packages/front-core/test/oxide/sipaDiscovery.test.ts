import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"

const { fetchRecordsMock, historicalRecordsMock, selectResolverMock } = vi.hoisted(() => ({
  fetchRecordsMock: vi.fn(),
  historicalRecordsMock: vi.fn(),
  selectResolverMock: vi.fn(),
}))

// The sdk's L1 record reads are faked, and AztecAddress gets a minimal fromString/toString fake.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1682
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  sipaResolverOperatorsOf: (await importOriginal<typeof import("@obsidion/sdk")>())
    .sipaResolverOperatorsOf,
  readSipaResolverOperatorEvents: fetchRecordsMock,
  fetchHistoricalSipaResolverOperators: historicalRecordsMock,
  selectManifestResolverOperator: selectResolverMock,
}))
// eslint-disable-next-line no-restricted-syntax -- ZKM-1682
vi.mock("@aztec-labs/aztec.js/addresses", () => ({
  AztecAddress: {
    fromStringUnsafe: (value: string) => ({ toString: () => value.toLowerCase() }),
  },
}))
import { setupSipaDiscovery as setup } from "../../src/oxide/sipaDiscovery"
import { deploymentScans } from "../../src/oxide/resolverOperatorRecords"
import { createPace } from "@obsidion/core/cadence"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { queries } from "../../src/engine/runtime/query"
import { memoryStore } from "../../src/engine/store/store"

/** Each test's scans start empty. */
let scans = deploymentScans(
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
  () => CLIENT,
  openDatabase(memoryBackend()),
)
const setupSipaDiscovery = (deps: Omit<Parameters<typeof setup>[0], "scans">) =>
  setup({ ...deps, scans })

const DEPLOY_BLOCK = 900n
const HEAD = 1_000n
const BLOCK_SEC = 12
const DEPLOYED_AT = new Date(Number(DEPLOY_BLOCK) * BLOCK_SEC * 1000).toISOString()

const TUPLE = {
  deployedAt: DEPLOYED_AT,
  deployedAtBlock: String(DEPLOY_BLOCK),
  portal: "0x2c5a54e7fff0593778371ee02a8b31e39c0cf8fc",
  forwardingTable: "0xfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfb",
  registry: "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f",
  accountMetadataRegistry: "0x1c903b955dbc0c97252f1ce9e43f8c26e8f5635f",
  resolverOperator: "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871",
} as unknown as OxideEnvTuple

const RESOLVER_RECORD = {
  owner: "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871",
  l2Address: "0x2589c51355cabd0722def6dabd818a309c4a8fc2d4cbc3ce2bf2eaaf59318456",
  url: "https://gw.example/{sender}/{data}.json",
  oxidePortal: "0x2c5a54e7fff0593778371ee02a8b31e39c0cf8fc",
  forwardingTable: "0xfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfb",
}

const CLIENT = {
  readContract: vi.fn(),
  getBlockNumber: async () => HEAD,
  getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({
    timestamp: BigInt(blockNumber) * BigInt(BLOCK_SEC),
  }),
} as never

function makePxe() {
  return {
    registerTaggingSecretSource: vi.fn(async (source: unknown) => source),
  }
}

/** The senders the PXE holds, in the order they were registered. */
const sendersOf = (pxe: ReturnType<typeof makePxe>) =>
  pxe.registerTaggingSecretSource.mock.calls.map(([source]) =>
    (source as { sender: { toString(): string } }).sender.toString(),
  )

beforeEach(() => {
  scans = deploymentScans(
    queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
    () => CLIENT,
    openDatabase(memoryBackend()),
  )
  fetchRecordsMock
    .mockReset()
    .mockResolvedValue([{ record: RESOLVER_RECORD, blockNumber: DEPLOY_BLOCK, logIndex: 0 }])
  historicalRecordsMock.mockReset().mockResolvedValue([RESOLVER_RECORD])
  selectResolverMock.mockReset().mockReturnValue(RESOLVER_RECORD)
})

describe("setupSipaDiscovery", () => {
  it("registers the L2 sender of the resolver the manifest selects", async () => {
    const pxe = makePxe()

    await setupSipaDiscovery({ pxe, publicClient: CLIENT, tuple: TUPLE })

    expect(fetchRecordsMock).toHaveBeenCalledWith(CLIENT, TUPLE.accountMetadataRegistry, {
      fromBlock: DEPLOY_BLOCK,
      toBlock: HEAD,
    })
    expect(selectResolverMock).toHaveBeenCalledWith([RESOLVER_RECORD], {
      forwardingTable: TUPLE.forwardingTable,
      resolverOperator: TUPLE.resolverOperator,
      resolverGatewayUrl: TUPLE.resolverGatewayUrl,
    })
    expect(sendersOf(pxe)).toEqual([RESOLVER_RECORD.l2Address])
  })

  // The resolver tags SIPA events from address keys, with no handshake, so a PXE that skips this
  // registration never finds a deposit sent to the user's name.
  it("registers the resolver as an address-derived tagging source", async () => {
    const pxe = makePxe()

    await setupSipaDiscovery({
      pxe,
      publicClient: CLIENT,
      tuple: TUPLE,
      sponsorFpc: "fpc-marker" as never,
    })

    const sources = pxe.registerTaggingSecretSource.mock.calls.map(
      ([source]) => source as { kind: string; sender: { toString(): string } },
    )
    expect(sources[0]!.kind).toBe("address-derived")
    expect(sources[0]!.sender.toString()).toBe(RESOLVER_RECORD.l2Address)
  })

  it("bounds a historical scan by the caller's head, so one probe reads against one tip", async () => {
    const getBlockNumber = vi.fn(async () => HEAD)
    const client = {
      readContract: vi.fn(),
      getBlockNumber,
      getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({
        timestamp: BigInt(blockNumber) * BigInt(BLOCK_SEC),
      }),
    } as never

    await setupSipaDiscovery({
      pxe: makePxe(),
      publicClient: client,
      tuple: TUPLE,
      historical: true,
      scanHead: 980n,
    })

    expect(historicalRecordsMock).toHaveBeenCalledWith(
      client,
      TUPLE.accountMetadataRegistry,
      { fromBlock: DEPLOY_BLOCK, toBlock: 980n },
      expect.objectContaining({ forwardingTable: TUPLE.forwardingTable }),
    )
    expect(getBlockNumber).not.toHaveBeenCalled()
  })

  it("registers every historical sender without reading the current operator record", async () => {
    const rotated = { ...RESOLVER_RECORD, l2Address: "0x" + "12".repeat(32) }
    historicalRecordsMock.mockResolvedValue([RESOLVER_RECORD, rotated])
    const pxe = makePxe()
    await setupSipaDiscovery({
      pxe,
      publicClient: CLIENT,
      tuple: TUPLE,
      historical: true,
    })
    expect(sendersOf(pxe)).toEqual([RESOLVER_RECORD.l2Address, rotated.l2Address])
    expect(fetchRecordsMock).not.toHaveBeenCalled()
    expect(selectResolverMock).not.toHaveBeenCalled()
    expect(historicalRecordsMock).toHaveBeenCalledWith(
      CLIENT,
      TUPLE.accountMetadataRegistry,
      { fromBlock: DEPLOY_BLOCK, toBlock: HEAD },
      expect.objectContaining({ forwardingTable: TUPLE.forwardingTable }),
    )
  })

  it("does not substitute a current sender when historical discovery fails", async () => {
    historicalRecordsMock.mockRejectedValue(new Error("no historical resolver matches"))
    const pxe = makePxe()
    await expect(
      setupSipaDiscovery({
        pxe,
        publicClient: CLIENT,
        tuple: TUPLE,
        historical: true,
      }),
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1682
    ).rejects.toThrow("no historical resolver matches")
    expect(fetchRecordsMock).not.toHaveBeenCalled()
    expect(pxe.registerTaggingSecretSource).not.toHaveBeenCalled()
  })

  it("rejects a non-matching current tuple", async () => {
    selectResolverMock.mockImplementation(() => {
      throw new Error("no resolver record matches the manifest forwarding table")
    })
    await expect(
      setupSipaDiscovery({
        pxe: makePxe(),
        publicClient: CLIENT,
        tuple: TUPLE,
      }),
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1682
    ).rejects.toThrow(/no resolver record/)
  })

  // A SIPA-set replacement moves the operator's record and republishes the manifest one after the
  // other, in either order. The scan waits on this setup, so it must not stop in between, and the
  // manifest's operator must still be the only one it takes.
  describe("while the operator's record and the manifest name different tables", () => {
    const NEW_TABLE = "0x7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b"
    const SQUATTER = "0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a"
    const moved = {
      ...RESOLVER_RECORD,
      l2Address: "0x" + "34".repeat(32),
      forwardingTable: NEW_TABLE,
    }
    const squatter = { ...RESOLVER_RECORD, owner: SQUATTER, l2Address: "0x" + "56".repeat(32) }
    const setUp = (records: (typeof RESOLVER_RECORD)[], tuple: OxideEnvTuple = TUPLE) => {
      fetchRecordsMock.mockResolvedValue(
        records.map((record, logIndex) => ({ record, blockNumber: DEPLOY_BLOCK, logIndex })),
      )
      const pxe = makePxe()
      const result = setupSipaDiscovery({ pxe, publicClient: CLIENT, tuple })
      return { pxe, result }
    }

    beforeEach(async () => {
      const actual = await vi.importActual<typeof import("@obsidion/sdk")>("@obsidion/sdk")
      selectResolverMock.mockImplementation(actual.selectManifestResolverOperator)
    })

    it.each([
      ["alone", [moved]],
      ["beside a squatter's record on the manifest's table", [squatter, moved]],
    ])(
      "registers the operator the manifest names, on its record's table, %s",
      async (_, records) => {
        const { pxe, result } = setUp(records)
        await result

        expect(sendersOf(pxe)).toEqual([moved.l2Address])
      },
    )

    it.each([
      [
        "a squatter's record on another table, with none of the named operator",
        [{ ...squatter, forwardingTable: NEW_TABLE }],
        TUPLE,
      ],
      ["a manifest that names no operator", [moved], { ...TUPLE, resolverOperator: undefined }],
    ])("rejects %s", async (_, records, tuple) => {
      const { pxe, result } = setUp(records, tuple as OxideEnvTuple)

      await expect(result).rejects.toBeInstanceOf(Error)
      expect(pxe.registerTaggingSecretSource).not.toHaveBeenCalled()
    })
  })

  it("throws on a staging-shaped tuple (no SIPA surface) before any PXE call", async () => {
    for (const missing of ["accountMetadataRegistry", "portal"]) {
      const pxe = makePxe()
      const tuple = { ...TUPLE, [missing]: undefined } as unknown as OxideEnvTuple
      await expect(
        setupSipaDiscovery({
          pxe,
          publicClient: CLIENT,
          tuple,
        }),
        // eslint-disable-next-line no-restricted-syntax -- ZKM-1682
      ).rejects.toThrow(/SIPA surface/)
      expect(pxe.registerTaggingSecretSource).not.toHaveBeenCalled()
    }
  })

  it("throws on a tuple that names no forwarding table, registering no sender", async () => {
    const pxe = makePxe()
    const tuple = { ...TUPLE, forwardingTable: undefined } as unknown as OxideEnvTuple
    await expect(
      setupSipaDiscovery({ pxe, publicClient: CLIENT, tuple }),
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1682
    ).rejects.toThrow(/lacks forwardingTable/)
    expect(selectResolverMock).not.toHaveBeenCalled()
    expect(pxe.registerTaggingSecretSource).not.toHaveBeenCalled()
  })
})
