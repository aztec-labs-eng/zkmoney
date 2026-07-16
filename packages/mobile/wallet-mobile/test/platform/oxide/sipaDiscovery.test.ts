import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"

const { fetchRecordsMock, selectResolverMock, FAKE_ARTIFACT } = vi.hoisted(() => ({
  fetchRecordsMock: vi.fn(),
  selectResolverMock: vi.fn(),
  FAKE_ARTIFACT: { name: "SIPABroadcaster", functions: [] },
}))

// The composition's collaborators: the sdk reads are unit-tested in the sdk
// package; the bundled artifact loader needs no real artifact here. The
// mobile @aztec/foundation fork isn't built in CI, so AztecAddress gets a
// minimal fromStringUnsafe/toString fake instead of the real aztec.js module.
vi.mock("@obsidion/sdk", () => ({
  fetchSipaResolverRecords: fetchRecordsMock,
  selectManifestSipaResolver: selectResolverMock,
  getSipaBroadcasterArtifact: () => FAKE_ARTIFACT,
  // Enums re-exported by front-core's transactions barrel, which loads transitively here
  // (its constants module reads these at import time). Not exercised by discovery.
  TokenActionEnum: { SEND: "send", RECEIVE: "receive" },
  OtherActionEnum: { FAUCET: "faucet", CONTRACT_CALL: "contract_call" },
  TransactionStatusEnum: { PENDING: "pending", SUCCESS: "success", FAILED: "failed" },
  QueueStatus: { PENDING: "pending", SUCCESS: "success", FAILED: "failed" },
  Network: { TESTNET: "testnet", SANDBOX: "sandbox", MAINNET: "mainnet" },
}))
vi.mock("@aztec/aztec.js/addresses", () => ({
  AztecAddress: {
    fromStringUnsafe: (value: string) => ({ toString: () => value.toLowerCase() }),
  },
}))
// Deterministic artifact + generation: the real loader pulls large JSON artifacts and
// front-core's generation registry; the registration-shape branch is what's under test.
vi.mock("../../../src/platform/oxide/sipaBroadcasterArtifact", () => ({
  getGenerationSipaBroadcasterArtifact: () => FAKE_ARTIFACT,
}))
vi.mock("@obsidion/front-core", () => ({
  canonicalGenerationStack: () => "v4",
}))
// oxideRegistrationDeps reads NETWORK from the app config, which boots the expo
// runtime under vitest — mock it out like the sibling oxide tests do.
vi.mock("../../../src/config", () => ({ NETWORK: "testnet" }))

import { setupSipaDiscovery } from "../../../src/platform/oxide/sipaDiscovery"

const TUPLE = {
  registry: "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f",
  pool: "0x1DDbB070F55c51b970cba7Ae185A1adC8BcC43DF",
  depositFeeStore: "0x6f94c6c6014199ae899e086ec75b6a2245371ce3",
  l2SipaBroadcaster: "0x29c4d02a2e26828eb5efb19467719a8430b7993ce18f4a6506f79f6ce072f796",
} as unknown as OxideEnvTuple

const RESOLVER_RECORD = {
  owner: "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871",
  l2Address: "0x2589c51355cabd0722def6dabd818a309c4a8fc2d4cbc3ce2bf2eaaf59318456",
  url: "https://gw.example/{sender}/{data}.json",
  depositPool: "0x1DDbB070F55c51b970cba7Ae185A1adC8BcC43DF",
  depositFeeStore: "0x6f94c6c6014199ae899e086ec75b6a2245371ce3",
}

const INSTANCE = { address: "instance-marker" }
const CLIENT = { readContract: vi.fn() } as never

function makePxe() {
  return {
    registerSender: vi.fn(async (sender: AztecAddress) => sender),
    registerContractClass: vi.fn(async () => undefined),
    registerContract: vi.fn(async () => undefined),
  }
}

function makeNode(instance: unknown = INSTANCE) {
  return { getContract: vi.fn(async () => instance as never) }
}

beforeEach(() => {
  fetchRecordsMock.mockReset().mockResolvedValue([RESOLVER_RECORD])
  selectResolverMock.mockReset().mockReturnValue(RESOLVER_RECORD)
})

describe("setupSipaDiscovery", () => {
  it("registers the selected resolver's L2 sender, then the Publisher instance + artifact", async () => {
    const pxe = makePxe()
    const node = makeNode()

    const result = await setupSipaDiscovery({ pxe, node, publicClient: CLIENT, tuple: TUPLE })

    expect(fetchRecordsMock).toHaveBeenCalledWith(CLIENT, TUPLE.registry)
    expect(selectResolverMock).toHaveBeenCalledWith([RESOLVER_RECORD], {
      pool: TUPLE.pool,
      depositFeeStore: TUPLE.depositFeeStore,
      resolverGatewayUrl: TUPLE.resolverGatewayUrl,
      preferredOwner: "0xe959F1c4F84C55c10114f3FA46a8DcFB51ab8d30",
      failOnAmbiguousMatch: false,
    })

    expect(pxe.registerSender).toHaveBeenCalledTimes(1)
    const sender = pxe.registerSender.mock.calls[0][0]
    expect(sender.toString()).toBe(RESOLVER_RECORD.l2Address)

    expect(node.getContract).toHaveBeenCalledTimes(1)
    expect(node.getContract.mock.calls[0][0].toString()).toBe(TUPLE.l2SipaBroadcaster)
    // canonical stack is v4 here → the combined 4.3.0 registration shape; the v5
    // split (registerContractClass + registerContract(instance)) is the other branch.
    expect(pxe.registerContractClass).not.toHaveBeenCalled()
    expect(pxe.registerContract).toHaveBeenCalledWith({
      instance: INSTANCE,
      artifact: FAKE_ARTIFACT,
    })

    expect(result.resolver).toBe(RESOLVER_RECORD)
    expect(result.broadcaster.toString()).toBe(TUPLE.l2SipaBroadcaster)
  })

  it("throws on a staging-shaped tuple (no SIPA surface) before any PXE call", async () => {
    for (const missing of ["registry", "pool", "depositFeeStore", "l2SipaBroadcaster"]) {
      const pxe = makePxe()
      const tuple = { ...TUPLE, [missing]: undefined } as unknown as OxideEnvTuple
      await expect(
        setupSipaDiscovery({ pxe, node: makeNode(), publicClient: CLIENT, tuple }),
      ).rejects.toThrow(/SIPA surface/)
      expect(pxe.registerSender).not.toHaveBeenCalled()
      expect(pxe.registerContract).not.toHaveBeenCalled()
    }
  })

  it("throws when the node has no instance at l2SipaBroadcaster; the Publisher stays unregistered", async () => {
    const pxe = makePxe()
    await expect(
      setupSipaDiscovery({ pxe, node: makeNode(null), publicClient: CLIENT, tuple: TUPLE }),
    ).rejects.toThrow(/SIPABroadcaster instance not found/)
    expect(pxe.registerContract).not.toHaveBeenCalled()
  })
})
