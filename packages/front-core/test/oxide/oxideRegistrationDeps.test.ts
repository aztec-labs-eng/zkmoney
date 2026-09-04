import { afterEach, describe, expect, it, vi } from "vitest"
import { keccak256, type Address, type Hex, type PublicClient } from "viem"
import { Fr } from "@aztec/foundation/curves/bn254"
import { EthAddress } from "@aztec/foundation/eth-address"
import { decodeRegistrationIntentData, decodeRegistrationRecord } from "@oxide/l1-contracts"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { Network } from "@obsidion/core/constants"
import { AccountStorage } from "../../src/core/storages/AccountStorage"

const sdkMocks = vi.hoisted(() => ({
  fetchSipaResolverOperators: vi.fn(),
  selectManifestResolverOperator: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  fetchSipaResolverOperators: sdkMocks.fetchSipaResolverOperators,
  selectManifestResolverOperator: sdkMocks.selectManifestResolverOperator,
}))

import { PREFERRED_RESOLVER_OWNER, SipaSelfResolver } from "@obsidion/sdk"
import { deriveXmtpPublicKey } from "../../src/oxide/oxideAccountKeys"
import {
  createRegistrationSipaDeriver,
  fetchSignupResolverOperator,
  NO_NAME_PORTAL_RECIPIENT,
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

describe("createRegistrationSipaDeriver", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetAllMocks()
  })

  it("commits the wallet's XMTP key into the record and registration intent on every derivation", async () => {
    const tuple = {
      ...DEV_TUPLE,
      pool: FACTORY,
      depositFeeStore: FACTORY,
      accountMetadataRegistry: FACTORY,
      sipaFactory: FACTORY,
    }
    const env = oxideEnvFromTuple(tuple, {
      resolverOperator: RESOLVER,
      l1ChainId: 31337,
      accountFactory: FACTORY,
      namePortalRecipient: NO_NAME_PORTAL_RECIPIENT,
    })
    sdkMocks.fetchSipaResolverOperators.mockResolvedValue([])
    sdkMocks.selectManifestResolverOperator.mockReturnValue({
      owner: RESOLVER,
      oxidePortal: tuple.pool,
      depositFeeStore: tuple.depositFeeStore,
      resolverPublicKey: { x: 1n, y: 2n },
    })
    // ECDH and L1 prediction are separate concerns; key derivation and both codecs stay real.
    vi.spyOn(SipaSelfResolver.prototype, "resolve").mockResolvedValue({
      day: 0,
      nonce: 0,
      messageSecret: new Fr(2n),
      recipientHash: new Fr(3n),
      recoveryAddress: EthAddress.fromString(FACTORY),
    })
    const publicClient = {
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        if (functionName === "registrationSIPAImplementation" || functionName === "predictSIPA") {
          return FACTORY
        }
        throw new Error(`Unexpected contract read: ${functionName}`)
      }),
    } as unknown as PublicClient
    const derive = createRegistrationSipaDeriver({
      publicClient,
      env,
      tuple,
      network: Network.TESTNET,
    })
    const input = {
      owner: FACTORY,
      nameHash: new Fr(4n).toString() as Hex,
      l2Address: new Fr(5n).toString() as Hex,
      beneficiaryId: 1,
      masterSecret: new Fr(6n),
    }

    const first = await derive(input)
    const resumed = await derive(input)
    const expected = deriveXmtpPublicKey(input.masterSecret)
    expect(decodeRegistrationRecord(first.recordData).record.xmtpPublicKey).toEqual(expected)
    expect(decodeRegistrationIntentData(first.registrationData).record.xmtpPublicKey).toEqual(
      expected,
    )
    expect(first.sipaArgs.intentHash).toBe(keccak256(first.registrationData))
    expect(resumed.recordData).toBe(first.recordData)
    expect(resumed.registrationData).toBe(first.registrationData)

    const other = await derive({ ...input, masterSecret: new Fr(7n) })
    expect(decodeRegistrationRecord(other.recordData).record.xmtpPublicKey).toEqual(
      deriveXmtpPublicKey(new Fr(7n)),
    )
    expect(decodeRegistrationRecord(other.recordData).record.xmtpPublicKey).not.toEqual(expected)
  })
})

describe("oxideEnvFromTuple", () => {
  const OPTS = {
    resolverOperator: RESOLVER,
    l1ChainId: 11155111,
    accountFactory: FACTORY,
    namePortalRecipient: NO_NAME_PORTAL_RECIPIENT,
  }

  it("maps the registration block (supplied factory → factory, string rollupVersion → bigint, token → feeToken)", () => {
    const env = oxideEnvFromTuple(DEV_TUPLE, OPTS)
    expect(env).toEqual({
      registry: "0x0000000000000000000000000000000000000001",
      factory: FACTORY,
      entryPoint: "0x0000000000000000000000000000000000000003",
      ensDomain: "oxidestaging.eth",
      resolverOperator: RESOLVER,
      rollupVersion: 3n,
      l1ChainId: 11155111,
      feeToken: "0x0000000000000000000000000000000000000004",
      namePortalRecipient: NO_NAME_PORTAL_RECIPIENT,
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
  it("returns the tuple's factory, validated, on every network", () => {
    expect(resolveOxideAccountFactory({ tuple: DEV_TUPLE })).toBe(FACTORY)
  })

  it("throws on an absent / zero / malformed tuple factory", () => {
    for (const accountFactory of [undefined, "", `0x${"0".repeat(40)}`, "0x1234"]) {
      const tuple = { ...DEV_TUPLE, accountFactory } as unknown as OxideEnvTuple
      expect(() => resolveOxideAccountFactory({ tuple })).toThrow(/accountFactory/)
    }
  })
})

describe("fetchSignupResolverOperator", () => {
  afterEach(() => vi.resetAllMocks())

  const LIVE_TUPLE = {
    accountMetadataRegistry: "0x0000000000000000000000000000000000000011",
    pool: "0x0000000000000000000000000000000000000002",
    depositFeeStore: "0x0000000000000000000000000000000000000003",
    resolverGatewayUrl: "https://gw.example",
  } as unknown as OxideEnvTuple

  it("selects the manifest-matched record (preferring the known operator) and records its owner", async () => {
    const records = [{ owner: "0xdead" }]
    sdkMocks.fetchSipaResolverOperators.mockResolvedValue(records)
    sdkMocks.selectManifestResolverOperator.mockReturnValue({ owner: RESOLVER })

    const owner = await fetchSignupResolverOperator({} as never, LIVE_TUPLE, Network.TESTNET)

    expect(owner).toBe(RESOLVER)
    expect(sdkMocks.fetchSipaResolverOperators).toHaveBeenCalledWith(
      {},
      LIVE_TUPLE.accountMetadataRegistry,
    )
    expect(sdkMocks.selectManifestResolverOperator).toHaveBeenCalledWith(records, {
      pool: LIVE_TUPLE.pool,
      depositFeeStore: LIVE_TUPLE.depositFeeStore,
      resolverGatewayUrl: LIVE_TUPLE.resolverGatewayUrl,
      preferredOwner: PREFERRED_RESOLVER_OWNER,
      failOnAmbiguousMatch: false,
    })
  })

  it("throws before any read when the manifest lacks the resolver-selection surface", async () => {
    const tuple = { ...LIVE_TUPLE, depositFeeStore: undefined } as unknown as OxideEnvTuple
    await expect(fetchSignupResolverOperator({} as never, tuple, Network.TESTNET)).rejects.toThrow(
      /resolver-selection surface/,
    )
    expect(sdkMocks.fetchSipaResolverOperators).not.toHaveBeenCalled()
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
