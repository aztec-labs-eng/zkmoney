import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"

const {
  fetchRecordsMock,
  fetchRecordMock,
  selectResolverMock,
  registerVendoredMock,
  FAKE_ARTIFACT,
} = vi.hoisted(() => ({
  fetchRecordsMock: vi.fn(),
  fetchRecordMock: vi.fn(),
  selectResolverMock: vi.fn(),
  registerVendoredMock: vi.fn(),
  FAKE_ARTIFACT: { name: "SIPABroadcaster", functions: [] },
}))

// package; the bundled artifact loader needs no real artifact here. AztecAddress
// gets a minimal fromString/toString fake, the per-network policy is stubbed so
// the test pins that discovery THREADS it into the resolver selection, and the
// canonical generation stack is pinned to v4 so the combined-registration branch
// is what's asserted.
vi.mock("@obsidion/sdk", () => ({
  fetchSipaResolverOperators: fetchRecordsMock,
  fetchSipaResolverOperator: fetchRecordMock,
  registerVendoredInstance: registerVendoredMock,
  selectManifestResolverOperator: selectResolverMock,
  resolverSelectionPolicy: (network: string) =>
    network === "mainnet"
      ? { failOnAmbiguousMatch: true }
      : {
          preferredOwner: "0xe959F1c4F84C55c10114f3FA46a8DcFB51ab8d30",
          failOnAmbiguousMatch: false,
        },
  Network: { TESTNET: "testnet", SANDBOX: "sandbox", MAINNET: "mainnet" },
}))
vi.mock("@aztec/aztec.js/addresses", () => ({
  AztecAddress: {
    fromStringUnsafe: (value: string) => ({ toString: () => value.toLowerCase() }),
  },
}))
// Pin the canonical generation stack to v4 so the combined-registration branch is
// exercised; the v5 split (registerContractClass + registerContract(instance)) is
// the other branch. The artifact loader is stubbed to a fake — the branch, not the
// artifact bytes, is what's under test.
vi.mock("src/core", () => ({
  canonicalGenerationStack: () => "v4",
}))
vi.mock("../../src/oxide/generationSipaBroadcasterArtifact", () => ({
  getGenerationSipaBroadcasterArtifact: () => FAKE_ARTIFACT,
}))
import { Network } from "@obsidion/sdk"
import { BroadcasterClassMismatchError, setupSipaDiscovery } from "../../src/oxide/sipaDiscovery"

const PREFERRED_RESOLVER_OWNER = "0xe959F1c4F84C55c10114f3FA46a8DcFB51ab8d30"

const TUPLE = {
  registry: "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f",
  accountMetadataRegistry: "0x1c903b955dbc0c97252f1ce9e43f8c26e8f5635f",
  pool: "0x1DDbB070F55c51b970cba7Ae185A1adC8BcC43DF",
  l2SipaBroadcaster: "0x29c4d02a2e26828eb5efb19467719a8430b7993ce18f4a6506f79f6ce072f796",
} as unknown as OxideEnvTuple

const RESOLVER_RECORD = {
  owner: "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871",
  l2Address: "0x2589c51355cabd0722def6dabd818a309c4a8fc2d4cbc3ce2bf2eaaf59318456",
  url: "https://gw.example/{sender}/{data}.json",
  depositPool: "0x1DDbB070F55c51b970cba7Ae185A1adC8BcC43DF",
}

const INSTANCE = { address: "instance-marker" }
const CLIENT = { readContract: vi.fn() } as never
const SANDBOX = Network.SANDBOX

function makePxe() {
  return {
    registerSender: vi.fn(async (sender: unknown) => sender),
    registerContractClass: vi.fn(async () => undefined),
    registerContract: vi.fn(async () => undefined),
  }
}

function makeNode(instance: unknown = INSTANCE) {
  return { getContract: vi.fn(async () => instance as never) }
}

beforeEach(() => {
  fetchRecordsMock.mockReset().mockResolvedValue([RESOLVER_RECORD])
  fetchRecordMock.mockReset().mockResolvedValue(null)
  selectResolverMock.mockReset().mockReturnValue(RESOLVER_RECORD)
  registerVendoredMock.mockReset().mockResolvedValue({ ok: true, instance: INSTANCE })
})

const RETIRED_VERSION = {
  supported: true as const,
  family: "sipaBroadcaster" as const,
  classId: "0x" + "1b".repeat(32),
  interfaceId: "sipa-broadcaster-v1",
  loadArtifact: async () => FAKE_ARTIFACT as never,
}

describe("setupSipaDiscovery with a declared broadcaster version", () => {
  it("registers the declared class through the PXE-first binding, never the build's own artifact", async () => {
    const pxe = makePxe()
    const node = makeNode()
    const result = await setupSipaDiscovery({
      pxe,
      node,
      publicClient: CLIENT,
      tuple: TUPLE,
      network: SANDBOX,
      broadcasterVersion: RETIRED_VERSION,
    })
    expect(registerVendoredMock).toHaveBeenCalledTimes(1)
    const [deps, address, version] = registerVendoredMock.mock.calls[0]!
    expect(deps.node).toBe(node)
    expect((address as { toString(): string }).toString()).toBe(TUPLE.l2SipaBroadcaster)
    expect(version).toBe(RETIRED_VERSION)
    expect(node.getContract).not.toHaveBeenCalled()
    expect(pxe.registerContract).not.toHaveBeenCalled()
    expect(result.broadcaster.toString()).toBe(TUPLE.l2SipaBroadcaster)
  })

  it("fails naming both classes when the chain runs another class than declared", async () => {
    registerVendoredMock.mockResolvedValue({
      ok: false,
      reason: "class-mismatch",
      onChainClassId: "0x" + "2f".repeat(32),
    })
    const call = setupSipaDiscovery({
      pxe: makePxe(),
      node: makeNode(),
      publicClient: CLIENT,
      tuple: TUPLE,
      network: SANDBOX,
      broadcasterVersion: RETIRED_VERSION,
    })
    await expect(call).rejects.toThrow(new RegExp(`${"2f".repeat(32)}.*${"1b".repeat(32)}`))
    await expect(call).rejects.toBeInstanceOf(BroadcasterClassMismatchError)
  })

  it("keeps the live path when no version is passed: the build's own artifact, no vendored binding", async () => {
    const pxe = makePxe()
    await setupSipaDiscovery({
      pxe,
      node: makeNode(),
      publicClient: CLIENT,
      tuple: TUPLE,
      network: SANDBOX,
    })
    expect(registerVendoredMock).not.toHaveBeenCalled()
    expect(pxe.registerContract).toHaveBeenCalledWith({
      instance: INSTANCE,
      artifact: FAKE_ARTIFACT,
    })
  })
})

describe("setupSipaDiscovery", () => {
  it("registers the selected resolver's L2 sender, then the Publisher instance + artifact", async () => {
    const pxe = makePxe()
    const node = makeNode()

    const result = await setupSipaDiscovery({
      pxe,
      node,
      publicClient: CLIENT,
      tuple: TUPLE,
      network: SANDBOX,
    })

    expect(fetchRecordsMock).toHaveBeenCalledWith(CLIENT, TUPLE.accountMetadataRegistry)
    expect(selectResolverMock).toHaveBeenCalledWith([RESOLVER_RECORD], {
      pool: TUPLE.pool,
      resolverGatewayUrl: TUPLE.resolverGatewayUrl,
      preferredOwner: PREFERRED_RESOLVER_OWNER,
      failOnAmbiguousMatch: false,
    })

    expect(pxe.registerSender).toHaveBeenCalledTimes(1)
    const sender = pxe.registerSender.mock.calls[0]![0] as { toString(): string }
    expect(sender.toString()).toBe(RESOLVER_RECORD.l2Address)

    expect(node.getContract).toHaveBeenCalledTimes(1)
    expect((node.getContract.mock.calls[0]![0] as { toString(): string }).toString()).toBe(
      TUPLE.l2SipaBroadcaster,
    )
    // canonical stack is v4 here -> the combined 4.3.0 registration shape; the v5
    // split (registerContractClass + registerContract(instance)) is the other branch.
    expect(pxe.registerContractClass).not.toHaveBeenCalled()
    expect(pxe.registerContract).toHaveBeenCalledWith({
      instance: INSTANCE,
      artifact: FAKE_ARTIFACT,
    })

    expect(result.resolver).toBe(RESOLVER_RECORD)
    expect(result.broadcaster.toString()).toBe(TUPLE.l2SipaBroadcaster)
  })

  it("reads the live operator's record on a retired registry, so the retired sender is registered", async () => {
    const live = {
      ...TUPLE,
      accountMetadataRegistry: "0x2c903b955dbc0c97252f1ce9e43f8c26e8f5635f",
      pool: "0x" + "bb".repeat(20),
    } as unknown as OxideEnvTuple
    const retiredRecord = { ...RESOLVER_RECORD, l2Address: "0x" + "0a".repeat(32) }
    // The retired registry predates the pinned event signature: nothing enumerates there.
    fetchRecordsMock.mockImplementation(async (_client: unknown, registry: string) =>
      registry === live.accountMetadataRegistry ? [RESOLVER_RECORD] : [],
    )
    selectResolverMock
      .mockImplementationOnce(() => {
        throw new Error("no resolver record matches the manifest pool")
      })
      .mockReturnValueOnce(RESOLVER_RECORD)
    fetchRecordMock.mockResolvedValue(retiredRecord)
    const pxe = makePxe()

    const result = await setupSipaDiscovery({
      pxe,
      node: makeNode(),
      publicClient: CLIENT,
      tuple: TUPLE,
      network: SANDBOX,
      resolverFallbackTuple: live,
    })

    expect(fetchRecordsMock).toHaveBeenCalledWith(CLIENT, live.accountMetadataRegistry)
    expect(selectResolverMock.mock.calls[1]![1]).toMatchObject({ pool: live.pool })
    expect(fetchRecordMock).toHaveBeenCalledWith(
      CLIENT,
      TUPLE.accountMetadataRegistry,
      RESOLVER_RECORD.owner,
    )
    expect(result.resolver).toBe(retiredRecord)
    const sender = pxe.registerSender.mock.calls[0]![0] as { toString(): string }
    expect(sender.toString()).toBe(retiredRecord.l2Address)
    // Discovery still targets the RETIRED deployment's Publisher.
    expect(result.broadcaster.toString()).toBe(TUPLE.l2SipaBroadcaster)
  })

  it("falls back to the live record when the retired registry holds none for that owner", async () => {
    const live = {
      ...TUPLE,
      accountMetadataRegistry: "0x2c903b955dbc0c97252f1ce9e43f8c26e8f5635f",
      pool: "0x" + "bb".repeat(20),
    } as unknown as OxideEnvTuple
    selectResolverMock
      .mockImplementationOnce(() => {
        throw new Error("no resolver record matches the manifest pool")
      })
      .mockReturnValueOnce(RESOLVER_RECORD)

    const result = await setupSipaDiscovery({
      pxe: makePxe(),
      node: makeNode(),
      publicClient: CLIENT,
      tuple: TUPLE,
      network: SANDBOX,
      resolverFallbackTuple: live,
    })

    expect(result.resolver).toBe(RESOLVER_RECORD)
  })

  it("on a shared registry re-pointed at the live pool, selects the live record without a second read", async () => {
    const live = { ...TUPLE, pool: "0x" + "bb".repeat(20) } as unknown as OxideEnvTuple
    selectResolverMock
      .mockImplementationOnce(() => {
        throw new Error("no resolver record matches the manifest pool")
      })
      .mockReturnValueOnce(RESOLVER_RECORD)

    const result = await setupSipaDiscovery({
      pxe: makePxe(),
      node: makeNode(),
      publicClient: CLIENT,
      tuple: TUPLE,
      network: SANDBOX,
      resolverFallbackTuple: live,
    })

    expect(fetchRecordsMock).toHaveBeenCalledTimes(1)
    expect(fetchRecordMock).not.toHaveBeenCalled()
    expect(selectResolverMock.mock.calls[1]![1]).toMatchObject({ pool: live.pool })
    expect(result.resolver).toBe(RESOLVER_RECORD)
  })

  it("without a fallback, a non-matching tuple still throws", async () => {
    selectResolverMock.mockImplementation(() => {
      throw new Error("no resolver record matches the manifest pool")
    })
    await expect(
      setupSipaDiscovery({
        pxe: makePxe(),
        node: makeNode(),
        publicClient: CLIENT,
        tuple: TUPLE,
        network: SANDBOX,
      }),
    ).rejects.toThrow(/no resolver record/)
  })

  it("throws on a staging-shaped tuple (no SIPA surface) before any PXE call", async () => {
    for (const missing of ["accountMetadataRegistry", "pool", "l2SipaBroadcaster"]) {
      const pxe = makePxe()
      const tuple = { ...TUPLE, [missing]: undefined } as unknown as OxideEnvTuple
      await expect(
        setupSipaDiscovery({
          pxe,
          node: makeNode(),
          publicClient: CLIENT,
          tuple,
          network: SANDBOX,
        }),
      ).rejects.toThrow(/SIPA surface/)
      expect(pxe.registerSender).not.toHaveBeenCalled()
      expect(pxe.registerContract).not.toHaveBeenCalled()
    }
  })

  it("throws when the node has no instance at l2SipaBroadcaster; the Publisher stays unregistered", async () => {
    const pxe = makePxe()
    await expect(
      setupSipaDiscovery({
        pxe,
        node: makeNode(null),
        publicClient: CLIENT,
        tuple: TUPLE,
        network: SANDBOX,
      }),
    ).rejects.toThrow(/SIPABroadcaster instance not found/)
    expect(pxe.registerContract).not.toHaveBeenCalled()
  })
})
