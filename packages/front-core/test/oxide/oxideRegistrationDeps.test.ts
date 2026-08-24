import { afterEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { Network } from "@obsidion/core/constants"
import { AccountStorage } from "../../src/core/storages/AccountStorage"

const sdkMocks = vi.hoisted(() => ({
  fetchSipaResolverRecords: vi.fn(),
  selectManifestSipaResolver: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  fetchSipaResolverRecords: sdkMocks.fetchSipaResolverRecords,
  selectManifestSipaResolver: sdkMocks.selectManifestSipaResolver,
}))

import { PREFERRED_RESOLVER_OWNER } from "@obsidion/sdk"
import {
  fetchSignupResolver,
  oxideEnvFromTuple,
  resolveOxideAccountFactory,
  resolveStoredR1Key,
} from "../../src/oxide/oxideRegistrationDeps"

const FACTORY = "0x0000000000000000000000000000000000000002" as Address

const DEV_TUPLE = {
  rollupVersion: "3",
  registry: "0x0000000000000000000000000000000000000001",
  accountFactory: FACTORY,
  entryPoint: "0x0000000000000000000000000000000000000003",
  ensDomain: "oxidestaging.eth",
  token: "0x0000000000000000000000000000000000000004",
} as unknown as OxideEnvTuple

const RESOLVER = "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871"

describe("oxideEnvFromTuple", () => {
  const OPTS = { resolver: RESOLVER, l1ChainId: 11155111, accountFactory: FACTORY }

  it("maps the registration block (supplied factory → factory, string rollupVersion → bigint, token → feeToken)", () => {
    const env = oxideEnvFromTuple(DEV_TUPLE, OPTS)
    expect(env).toEqual({
      registry: "0x0000000000000000000000000000000000000001",
      factory: FACTORY,
      entryPoint: "0x0000000000000000000000000000000000000003",
      ensDomain: "oxidestaging.eth",
      resolver: RESOLVER,
      rollupVersion: 3n,
      l1ChainId: 11155111,
      feeToken: "0x0000000000000000000000000000000000000004",
    })
  })

  it("throws when a required field (registry / ensDomain / factory / token) is absent", () => {
    for (const missing of [
      { registry: undefined },
      { ensDomain: undefined },
      { token: undefined },
    ]) {
      const tuple = { ...DEV_TUPLE, ...missing } as unknown as OxideEnvTuple
      expect(() => oxideEnvFromTuple(tuple, OPTS)).toThrow(/registration shared block/)
    }
    // An absent supplied factory (e.g. a staging tuple with no accountFactory) also throws.
    expect(() =>
      oxideEnvFromTuple(DEV_TUPLE, { ...OPTS, accountFactory: undefined as unknown as Address }),
    ).toThrow(/registration shared block/)
  })

  it("throws on a missing or non-numeric rollupVersion instead of coercing to 0", () => {
    for (const rollupVersion of ["", "abc", undefined]) {
      const tuple = { ...DEV_TUPLE, rollupVersion } as unknown as OxideEnvTuple
      expect(() => oxideEnvFromTuple(tuple, OPTS)).toThrow(/rollupVersion/)
    }
  })
})

describe("resolveOxideAccountFactory", () => {
  const MAINNET_FACTORY = "0x00000000000000000000000000000000000000ff"

  it("mainnet: returns the published registry factory (non-zero validated)", async () => {
    const getRegistryL1Addresses = vi.fn(async () => ({ factory: MAINNET_FACTORY }))
    const factory = await resolveOxideAccountFactory({
      network: Network.MAINNET,
      tuple: DEV_TUPLE,
      getRegistryL1Addresses,
    })
    expect(factory).toBe(MAINNET_FACTORY)
  })

  it("mainnet: throws on an empty / zero / malformed registry factory", async () => {
    for (const factory of ["", `0x${"0".repeat(40)}`, "0x1234"]) {
      await expect(
        resolveOxideAccountFactory({
          network: Network.MAINNET,
          tuple: DEV_TUPLE,
          getRegistryL1Addresses: async () => ({ factory }),
        }),
      ).rejects.toThrow(/factory/)
    }
  })

  it("testnet: returns tuple.accountFactory and never reads the registry", async () => {
    const getRegistryL1Addresses = vi.fn(async () => ({ factory: MAINNET_FACTORY }))
    const factory = await resolveOxideAccountFactory({
      network: Network.TESTNET,
      tuple: DEV_TUPLE,
      getRegistryL1Addresses,
    })
    expect(factory).toBe(FACTORY)
    expect(getRegistryL1Addresses).not.toHaveBeenCalled()
  })
})

describe("fetchSignupResolver", () => {
  afterEach(() => vi.resetAllMocks())

  const LIVE_TUPLE = {
    registry: "0x0000000000000000000000000000000000000001",
    pool: "0x0000000000000000000000000000000000000002",
    depositFeeStore: "0x0000000000000000000000000000000000000003",
    resolverGatewayUrl: "https://gw.example",
  } as unknown as OxideEnvTuple

  it("selects the manifest-matched record (preferring the known operator) and records its owner", async () => {
    const records = [{ owner: "0xdead" }]
    sdkMocks.fetchSipaResolverRecords.mockResolvedValue(records)
    sdkMocks.selectManifestSipaResolver.mockReturnValue({ owner: RESOLVER })

    const owner = await fetchSignupResolver({} as never, LIVE_TUPLE, Network.TESTNET)

    expect(owner).toBe(RESOLVER)
    expect(sdkMocks.fetchSipaResolverRecords).toHaveBeenCalledWith({}, LIVE_TUPLE.registry)
    expect(sdkMocks.selectManifestSipaResolver).toHaveBeenCalledWith(records, {
      pool: LIVE_TUPLE.pool,
      depositFeeStore: LIVE_TUPLE.depositFeeStore,
      resolverGatewayUrl: LIVE_TUPLE.resolverGatewayUrl,
      preferredOwner: PREFERRED_RESOLVER_OWNER,
      failOnAmbiguousMatch: false,
    })
  })

  it("throws before any read when the manifest lacks the resolver-selection surface", async () => {
    const tuple = { ...LIVE_TUPLE, depositFeeStore: undefined } as unknown as OxideEnvTuple
    await expect(fetchSignupResolver({} as never, tuple, Network.TESTNET)).rejects.toThrow(
      /resolver-selection surface/,
    )
    expect(sdkMocks.fetchSipaResolverRecords).not.toHaveBeenCalled()
  })
})

describe("resolveStoredR1Key", () => {
  afterEach(() => vi.restoreAllMocks())

  const stubStorage = (data: { pubkey: string } | null) =>
    vi
      .spyOn(AccountStorage, "get")
      .mockReturnValue({ getWebAuthnDataForCurrentAccount: async () => data } as never)

  it("maps a stored passkey public key to an oxide r1 key (no ceremony)", async () => {
    stubStorage({ pubkey: `0x${"ab".repeat(32)}${"cd".repeat(32)}` })
    expect(await resolveStoredR1Key()).toEqual({
      qx: `0x${"ab".repeat(32)}`,
      qy: `0x${"cd".repeat(32)}`,
    })
  })

  it("returns undefined when no passkey is stored (k1-only onboarding)", async () => {
    stubStorage(null)
    expect(await resolveStoredR1Key()).toBeUndefined()
  })
})
