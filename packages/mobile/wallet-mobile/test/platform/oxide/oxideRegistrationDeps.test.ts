import { afterEach, describe, expect, it, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { AccountStorage } from "@obsidion/front-core"

const sdkMocks = vi.hoisted(() => ({
  fetchSipaResolverRecords: vi.fn(),
  selectManifestSipaResolver: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  fetchSipaResolverRecords: sdkMocks.fetchSipaResolverRecords,
  selectManifestSipaResolver: sdkMocks.selectManifestSipaResolver,
}))

import {
  fetchSignupResolver,
  oxideEnvFromTuple,
  PREFERRED_RESOLVER_OWNER,
  resolveStoredR1Key,
} from "../../../src/platform/oxide/oxideRegistrationDeps"

const DEV_TUPLE = {
  rollupVersion: "3",
  registry: "0x0000000000000000000000000000000000000001",
  accountFactory: "0x0000000000000000000000000000000000000002",
  entryPoint: "0x0000000000000000000000000000000000000003",
  ensDomain: "oxidestaging.eth",
} as unknown as OxideEnvTuple

const RESOLVER = "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871"

describe("oxideEnvFromTuple", () => {
  it("maps the a1 block (accountFactory → factory, string rollupVersion → bigint)", () => {
    const env = oxideEnvFromTuple(DEV_TUPLE, { resolver: RESOLVER, l1ChainId: 11155111 })
    expect(env).toEqual({
      registry: "0x0000000000000000000000000000000000000001",
      factory: "0x0000000000000000000000000000000000000002",
      entryPoint: "0x0000000000000000000000000000000000000003",
      ensDomain: "oxidestaging.eth",
      resolver: RESOLVER,
      rollupVersion: 3n,
      l1ChainId: 11155111,
    })
  })

  it("throws when the a1 block is absent (staging-shaped manifest)", () => {
    const staging = { ...DEV_TUPLE, accountFactory: undefined } as unknown as OxideEnvTuple
    expect(() => oxideEnvFromTuple(staging, { resolver: RESOLVER, l1ChainId: 11155111 })).toThrow(
      /a1 shared block/,
    )
  })

  it("throws on a missing or non-numeric rollupVersion instead of coercing to 0", () => {
    for (const rollupVersion of ["", "abc", undefined]) {
      const tuple = { ...DEV_TUPLE, rollupVersion } as unknown as OxideEnvTuple
      expect(() => oxideEnvFromTuple(tuple, { resolver: RESOLVER, l1ChainId: 11155111 })).toThrow(
        /rollupVersion/,
      )
    }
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

    const owner = await fetchSignupResolver({} as never, LIVE_TUPLE)

    expect(owner).toBe(RESOLVER)
    expect(sdkMocks.fetchSipaResolverRecords).toHaveBeenCalledWith({}, LIVE_TUPLE.registry)
    expect(sdkMocks.selectManifestSipaResolver).toHaveBeenCalledWith(records, {
      pool: LIVE_TUPLE.pool,
      depositFeeStore: LIVE_TUPLE.depositFeeStore,
      resolverGatewayUrl: LIVE_TUPLE.resolverGatewayUrl,
      preferredOwner: PREFERRED_RESOLVER_OWNER,
    })
  })

  it("throws before any read when the manifest lacks the resolver-selection surface", async () => {
    const tuple = { ...LIVE_TUPLE, depositFeeStore: undefined } as unknown as OxideEnvTuple
    await expect(fetchSignupResolver({} as never, tuple)).rejects.toThrow(/resolver-selection surface/)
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
