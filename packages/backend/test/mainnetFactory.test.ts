import { describe, expect, it, vi } from "vitest"
import { getContractAddress } from "viem"
import {
  FACTORY_ARM_PHRASE,
  extractPreviousFactory,
  provisionMainnetFactory,
  readFactoryResolution,
  resolveMainnetFactory,
  validateFactoryOnChain,
  type FactoryChainReader,
  type ProvisionChainReader,
} from "../src/mainnetFactory.js"
import { predictAccountAddressLocally } from "@oxide/l1-contracts"

const FACTORY = "0x4cdcb56943088919e881f8d00a6db9083ef3b788"
const IMPLEMENTATION = "0x1111111111111111111111111111111111111111"
const OTHER = "0x2222222222222222222222222222222222222222"
const PROBE = "0x00000000000000000000000000000000000000ff"

/** A healthy mainnet reader: factory + implementation carry code, derivation agrees. */
function healthyClient(overrides: Partial<FactoryChainReader> = {}): FactoryChainReader {
  return {
    getChainId: async () => 1,
    getCode: async () => "0x6001" as `0x${string}`,
    readContract: async ({ functionName, address }) => {
      if (functionName === "implementation") return IMPLEMENTATION as `0x${string}`
      return predictAccountAddressLocally(address, PROBE)
    },
    ...overrides,
  }
}

function profileWith(factory: string | undefined) {
  return {
    current: "0.0.3",
    versions: {
      "0.0.3": {
        contracts: factory === undefined ? {} : { accountFactory: { address: factory } },
      },
    },
  }
}

describe("extractPreviousFactory", () => {
  it("returns the current version's accountFactory with its version id", () => {
    expect(extractPreviousFactory(profileWith(FACTORY))).toEqual({
      address: FACTORY,
      versionId: "0.0.3",
    })
  })

  it("returns null for an absent slot and for a null document", () => {
    expect(extractPreviousFactory(profileWith(undefined))).toBeNull()
    expect(extractPreviousFactory(null)).toBeNull()
  })

  it("fails closed on a document it cannot interpret", () => {
    expect(() => extractPreviousFactory("not a doc")).toThrow(/not a document/)
    expect(() => extractPreviousFactory({ versions: {} })).toThrow(/current\/versions/)
    expect(() => extractPreviousFactory({ current: "0.0.9", versions: {} })).toThrow(/names no version/)
    expect(() =>
      extractPreviousFactory({
        current: "0.0.3",
        versions: { "0.0.3": { contracts: { accountFactory: { address: 7 } } } },
      }),
    ).toThrow(/malformed/)
  })
})

describe("validateFactoryOnChain", () => {
  it("accepts a factory with code, implementation code, and matching derivation", async () => {
    await expect(validateFactoryOnChain(healthyClient(), FACTORY)).resolves.toBeUndefined()
  })

  it("refuses a non-mainnet chain id", async () => {
    const client = healthyClient({ getChainId: async () => 11155111 })
    await expect(validateFactoryOnChain(client, FACTORY)).rejects.toThrow(/mainnet-only/)
  })

  it("refuses a factory with no code", async () => {
    const client = healthyClient({ getCode: async () => undefined })
    await expect(validateFactoryOnChain(client, FACTORY)).rejects.toThrow(/reports no code/)
  })

  it("refuses an implementation with no code", async () => {
    const client = healthyClient({
      getCode: async ({ address }) =>
        address.toLowerCase() === IMPLEMENTATION ? undefined : ("0x6001" as `0x${string}`),
    })
    await expect(validateFactoryOnChain(client, FACTORY)).rejects.toThrow(/implementation .* no code/)
  })

  it("refuses a derivation mismatch", async () => {
    const client = healthyClient({
      readContract: async ({ functionName }) =>
        functionName === "implementation"
          ? (IMPLEMENTATION as `0x${string}`)
          : (OTHER as `0x${string}`),
    })
    await expect(validateFactoryOnChain(client, FACTORY)).rejects.toThrow(/derivation mismatch/)
  })
})

describe("resolveMainnetFactory", () => {
  it("finds the previous profile's factory and validates it — no deploy path exists here", async () => {
    const resolution = await resolveMainnetFactory({
      previousProfile: profileWith(FACTORY),
      profileId: "prod-v5",
      client: healthyClient(),
    })
    expect(resolution).toMatchObject({
      address: FACTORY,
      leg: "previous-profile",
      network: "mainnet",
      profileId: "prod-v5",
      versionId: "0.0.3",
    })
  })

  it("adopts an explicit address when the previous profile carries none", async () => {
    const resolution = await resolveMainnetFactory({
      previousProfile: profileWith(undefined),
      adoptAddress: FACTORY,
      client: healthyClient(),
    })
    expect(resolution).toMatchObject({ address: FACTORY, leg: "adopt" })
  })

  it("accepts adopt agreeing with the previous profile (resolves via the profile leg)", async () => {
    const resolution = await resolveMainnetFactory({
      previousProfile: profileWith(FACTORY),
      adoptAddress: FACTORY.toUpperCase().replace("0X", "0x"),
      client: healthyClient(),
    })
    expect(resolution.leg).toBe("previous-profile")
  })

  it("rejects adopt disagreeing with the previous profile", async () => {
    await expect(
      resolveMainnetFactory({
        previousProfile: profileWith(FACTORY),
        adoptAddress: OTHER,
        client: healthyClient(),
      }),
    ).rejects.toThrow(/refusing to pick one/)
  })

  it("rejects arming here outright, and doubly so alongside adopt", async () => {
    await expect(
      resolveMainnetFactory({
        previousProfile: null,
        armPhrase: FACTORY_ARM_PHRASE,
        client: healthyClient(),
      }),
    ).rejects.toThrow(/factory provision/)
    await expect(
      resolveMainnetFactory({
        previousProfile: null,
        armPhrase: FACTORY_ARM_PHRASE,
        adoptAddress: FACTORY,
        client: healthyClient(),
      }),
    ).rejects.toThrow(/contradictory/)
  })

  it("fails closed with both escape hatches named when no source exists", async () => {
    const error = await resolveMainnetFactory({
      previousProfile: null,
      client: healthyClient(),
    }).catch((e: Error) => e)
    expect(String(error)).toMatch(/Adopt an existing factory/)
    expect(String(error)).toMatch(/factory provision/)
    expect(String(error)).toMatch(/CLAIM_FPC_SALT/)
  })

  it("fails closed on a zero or malformed previous value — never falls through to adopt", async () => {
    await expect(
      resolveMainnetFactory({
        previousProfile: profileWith(`0x${"0".repeat(40)}`),
        adoptAddress: FACTORY,
        client: healthyClient(),
      }),
    ).rejects.toThrow(/zero address/)
    await expect(
      resolveMainnetFactory({
        previousProfile: profileWith("0x1234"),
        adoptAddress: FACTORY,
        client: healthyClient(),
      }),
    ).rejects.toThrow(/20-byte/)
  })

  it("rejects an adopt address that fails on-chain validation", async () => {
    const client = healthyClient({ getCode: async () => undefined })
    await expect(
      resolveMainnetFactory({
        previousProfile: profileWith(undefined),
        adoptAddress: FACTORY,
        client,
      }),
    ).rejects.toThrow(/reports no code/)
  })
})

describe("readFactoryResolution", () => {
  const resolution = JSON.stringify({
    address: FACTORY,
    leg: "previous-profile",
    network: "mainnet",
    sourceCommit: "abc",
    runId: "42",
  })

  it("returns a resolution whose identity matches", () => {
    expect(readFactoryResolution(resolution, { sourceCommit: "abc", runId: "42" }).address).toBe(
      FACTORY,
    )
  })

  it("fails closed on commit or run identity mismatch", () => {
    expect(() => readFactoryResolution(resolution, { sourceCommit: "def" })).toThrow(/re-run/)
    expect(() => readFactoryResolution(resolution, { runId: "43" })).toThrow(/re-run/)
  })

  it("fails closed when the file OMITS an identity the consumer expects — omission is not a pass", () => {
    const bare = JSON.stringify({ address: FACTORY, leg: "adopt", network: "mainnet" })
    expect(() => readFactoryResolution(bare, { sourceCommit: "abc" })).toThrow(/sourceCommit/)
    expect(() => readFactoryResolution(bare, { runId: "42" })).toThrow(/runId/)
    expect(() => readFactoryResolution(bare, { profileId: "prod-v5" })).toThrow(/profileId/)
  })

  it("fails closed on a malformed file, an unknown leg, and a zero address", () => {
    expect(() => readFactoryResolution("{}", {})).toThrow(/malformed/)
    expect(() =>
      readFactoryResolution(
        JSON.stringify({ network: "mainnet", address: FACTORY, leg: "fresh" }),
        {},
      ),
    ).toThrow(/unknown leg/)
    expect(() =>
      readFactoryResolution(
        JSON.stringify({ network: "mainnet", address: `0x${"0".repeat(40)}`, leg: "adopt" }),
        {},
      ),
    ).toThrow(/zero address/)
  })
})

describe("provisionMainnetFactory", () => {
  const DEPLOYER = { address: OTHER as `0x${string}` }
  const NONCE = 7
  const predicted = getContractAddress({ from: DEPLOYER.address, nonce: BigInt(NONCE) })

  function provisionClient(overrides: Partial<ProvisionChainReader> = {}): ProvisionChainReader {
    return {
      ...healthyClient({
        readContract: async ({ functionName, address }) => {
          if (functionName === "implementation") return IMPLEMENTATION as `0x${string}`
          return predictAccountAddressLocally(address, PROBE)
        },
      }),
      getBalance: async () => 10n ** 18n,
      getTransactionCount: async () => NONCE,
      estimateGas: async () => 500_000n,
      waitForTransactionReceipt: async () => ({ contractAddress: predicted }),
      getBlockNumber: async () => 100n,
      ...overrides,
    }
  }

  it("dry mode reports chain, funding, nonce, predictions, and gas without broadcasting", async () => {
    const wallet = { deployContract: vi.fn() }
    const lines: string[] = []
    const result = await provisionMainnetFactory({
      client: provisionClient(),
      wallet,
      deployer: DEPLOYER,
      dryRun: true,
      report: (k, v) => lines.push(`${k}=${v}`),
    })
    expect(result).toBeNull()
    expect(wallet.deployContract).not.toHaveBeenCalled()
    const keys = lines.map((l) => l.split("=")[0])
    expect(keys).toEqual(
      expect.arrayContaining([
        "deployer",
        "balance",
        "deployerNonce",
        "predictedFactory",
        "predictedImplementation",
        "estimatedGas",
      ]),
    )
  })

  it("live mode logs deployer, nonce, and both predictions before submission and the hash before waiting", async () => {
    const lines: string[] = []
    const wallet = {
      deployContract: vi.fn(async () => {
        for (const key of ["deployer", "deployerNonce", "predictedFactory", "predictedImplementation"]) {
          expect(lines.some((l) => l.startsWith(`${key}=`))).toBe(true)
        }
        return "0xhash" as `0x${string}`
      }),
    }
    const client = provisionClient({
      waitForTransactionReceipt: async () => {
        expect(lines.some((l) => l.startsWith("transactionHash="))).toBe(true)
        return { contractAddress: predicted }
      },
    })
    const factory = await provisionMainnetFactory({
      client,
      wallet,
      deployer: DEPLOYER,
      dryRun: false,
      report: (k, v) => lines.push(`${k}=${v}`),
    })
    expect(factory).toBe(predicted)
    expect(lines.some((l) => l === "verified=ok")).toBe(true)
  })

  it("reconciles the receipt against the prediction and names both on mismatch", async () => {
    const wallet = { deployContract: vi.fn(async () => "0xhash" as `0x${string}`) }
    const client = provisionClient({
      waitForTransactionReceipt: async () => ({ contractAddress: FACTORY as `0x${string}` }),
    })
    await expect(
      provisionMainnetFactory({
        client,
        wallet,
        deployer: DEPLOYER,
        dryRun: false,
        report: () => {},
      }),
    ).rejects.toThrow(/does not match prediction/)
  })

  it("refuses a non-mainnet chain before reporting anything", async () => {
    const wallet = { deployContract: vi.fn() }
    const lines: string[] = []
    await expect(
      provisionMainnetFactory({
        client: provisionClient({ getChainId: async () => 31337 }),
        wallet,
        deployer: DEPLOYER,
        dryRun: true,
        report: (k, v) => lines.push(`${k}=${v}`),
      }),
    ).rejects.toThrow(/mainnet-only/)
    expect(lines).toEqual([])
    expect(wallet.deployContract).not.toHaveBeenCalled()
  })
})
