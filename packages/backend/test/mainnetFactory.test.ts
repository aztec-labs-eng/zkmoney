import { describe, expect, it, vi } from "vitest"
import { getContractAddress } from "viem"
import { Network } from "@obsidion/core/constants"
import {
  FACTORY_ARM_PHRASE,
  FactoryCodeMissingError,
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
    await expect(
      validateFactoryOnChain(healthyClient(), FACTORY, Network.MAINNET),
    ).resolves.toBeUndefined()
  })

  it("checks the chain id the target network declares, not a hardcoded mainnet", async () => {
    // Sepolia's id against a mainnet deploy is the mis-pointed-RPC case.
    const sepolia = healthyClient({ getChainId: async () => 11155111 })
    await expect(validateFactoryOnChain(sepolia, FACTORY, Network.MAINNET)).rejects.toThrow(
      /serves chain 11155111.*mainnet declares 1/,
    )
    // …and the same client is correct for a testnet deploy.
    await expect(
      validateFactoryOnChain(sepolia, FACTORY, Network.TESTNET),
    ).resolves.toBeUndefined()
  })

  it("accepts sandbox's own chain id", async () => {
    const anvil = healthyClient({ getChainId: async () => 31337 })
    await expect(validateFactoryOnChain(anvil, FACTORY, Network.SANDBOX)).resolves.toBeUndefined()
  })

  it("raises a TYPED error for missing factory code — callers key deferral on exactly this", async () => {
    const client = healthyClient({ getCode: async () => undefined })
    await expect(validateFactoryOnChain(client, FACTORY, Network.MAINNET)).rejects.toBeInstanceOf(
      FactoryCodeMissingError,
    )
  })

  it("does NOT raise the typed error for the other failure modes", async () => {
    const noImpl = healthyClient({
      getCode: async ({ address }) =>
        address.toLowerCase() === IMPLEMENTATION ? undefined : ("0x6001" as `0x${string}`),
    })
    const implError = await validateFactoryOnChain(noImpl, FACTORY, Network.MAINNET).catch(
      (e: Error) => e,
    )
    expect(implError).not.toBeInstanceOf(FactoryCodeMissingError)
    expect(String(implError)).toMatch(/implementation .* no code/)

    const drift = healthyClient({
      readContract: async ({ functionName }) =>
        functionName === "implementation"
          ? (IMPLEMENTATION as `0x${string}`)
          : (OTHER as `0x${string}`),
    })
    const driftError = await validateFactoryOnChain(drift, FACTORY, Network.MAINNET).catch(
      (e: Error) => e,
    )
    expect(driftError).not.toBeInstanceOf(FactoryCodeMissingError)
    expect(String(driftError)).toMatch(/derivation mismatch/)

    const rpcDown = healthyClient({
      getCode: async () => {
        throw new Error("socket hang up")
      },
    })
    await expect(validateFactoryOnChain(rpcDown, FACTORY, Network.MAINNET)).rejects.not.toBeInstanceOf(
      FactoryCodeMissingError,
    )
  })
})

describe("resolveMainnetFactory", () => {
  it("finds the previous profile's factory and validates it — no deploy path exists here", async () => {
    const resolution = await resolveMainnetFactory({
      previousProfile: profileWith(FACTORY),
      profileId: "prod-v5",
      client: healthyClient(),
      network: Network.MAINNET,
    })
    expect(resolution).toMatchObject({
      address: FACTORY,
      kind: "resolved",
      network: Network.MAINNET,
      profileId: "prod-v5",
      versionId: "0.0.3",
    })
  })

  it("stamps the network it was told, not a literal", async () => {
    const resolution = await resolveMainnetFactory({
      previousProfile: profileWith(FACTORY),
      client: healthyClient({ getChainId: async () => 31337 }),
      network: Network.SANDBOX,
    })
    expect(resolution.network).toBe(Network.SANDBOX)
  })

  it("adopts an explicit address when the previous profile carries none", async () => {
    const resolution = await resolveMainnetFactory({
      previousProfile: profileWith(undefined),
      adoptAddress: FACTORY,
      client: healthyClient(),
      network: Network.MAINNET,
    })
    expect(resolution).toMatchObject({ address: FACTORY, kind: "resolved" })
  })

  it("rejects adopt disagreeing with the previous profile", async () => {
    await expect(
      resolveMainnetFactory({
        previousProfile: profileWith(FACTORY),
        adoptAddress: OTHER,
        client: healthyClient(),
        network: Network.MAINNET,
      }),
    ).rejects.toThrow(/refusing to pick one/)
  })

  it("rejects arming here outright, and doubly so alongside adopt", async () => {
    await expect(
      resolveMainnetFactory({
        previousProfile: null,
        armPhrase: FACTORY_ARM_PHRASE,
        client: healthyClient(),
        network: Network.MAINNET,
      }),
    ).rejects.toThrow(/factory provision/)
    await expect(
      resolveMainnetFactory({
        previousProfile: null,
        armPhrase: FACTORY_ARM_PHRASE,
        adoptAddress: FACTORY,
        client: healthyClient(),
        network: Network.MAINNET,
      }),
    ).rejects.toThrow(/contradictory/)
  })

  it("DEFERS rather than failing when no source exists — ClaimFPC is the authority", async () => {
    const resolution = await resolveMainnetFactory({
      previousProfile: null,
      client: healthyClient(),
      network: Network.MAINNET,
    })
    expect(resolution.kind).toBe("none")
    expect(resolution.address).toBeUndefined()
  })

  it("DEFERS when the profile names a factory that carries no code", async () => {
    const resolution = await resolveMainnetFactory({
      previousProfile: profileWith(FACTORY),
      client: healthyClient({ getCode: async () => undefined }),
      network: Network.MAINNET,
    })
    expect(resolution.kind).toBe("none")
  })

  it("stays FATAL on a zero or malformed previous value — deferral rescues dead, never malformed", async () => {
    await expect(
      resolveMainnetFactory({
        previousProfile: profileWith(`0x${"0".repeat(40)}`),
        adoptAddress: FACTORY,
        client: healthyClient(),
        network: Network.MAINNET,
      }),
    ).rejects.toThrow(/zero address/)
    await expect(
      resolveMainnetFactory({
        previousProfile: profileWith("0x1234"),
        adoptAddress: FACTORY,
        client: healthyClient(),
        network: Network.MAINNET,
      }),
    ).rejects.toThrow(/20-byte/)
  })

  it("stays FATAL on a derivation mismatch and on a transient RPC fault", async () => {
    await expect(
      resolveMainnetFactory({
        previousProfile: profileWith(FACTORY),
        client: healthyClient({
          readContract: async ({ functionName }) =>
            functionName === "implementation"
              ? (IMPLEMENTATION as `0x${string}`)
              : (OTHER as `0x${string}`),
        }),
        network: Network.MAINNET,
      }),
    ).rejects.toThrow(/derivation mismatch/)
    await expect(
      resolveMainnetFactory({
        previousProfile: profileWith(FACTORY),
        client: healthyClient({
          getCode: async () => {
            throw new Error("socket hang up")
          },
        }),
        network: Network.MAINNET,
      }),
    ).rejects.toThrow(/socket hang up/)
  })
})

describe("readFactoryResolution", () => {
  const MAINNET = { network: Network.MAINNET }
  const resolution = JSON.stringify({
    address: FACTORY,
    kind: "resolved",
    network: Network.MAINNET,
    sourceCommit: "abc",
    runId: "42",
  })

  it("returns a resolution whose identity matches", () => {
    const parsed = readFactoryResolution(resolution, { ...MAINNET, sourceCommit: "abc", runId: "42" })
    expect(parsed.kind).toBe("resolved")
    expect(parsed.address).toBe(FACTORY)
  })

  it("fails closed on commit or run identity mismatch", () => {
    expect(() => readFactoryResolution(resolution, { ...MAINNET, sourceCommit: "def" })).toThrow(/re-run/)
    expect(() => readFactoryResolution(resolution, { ...MAINNET, runId: "43" })).toThrow(/re-run/)
  })

  it("fails closed when the file OMITS an identity the consumer expects — omission is not a pass", () => {
    const bare = JSON.stringify({ address: FACTORY, kind: "resolved", network: Network.MAINNET })
    expect(() => readFactoryResolution(bare, { ...MAINNET, sourceCommit: "abc" })).toThrow(/sourceCommit/)
    expect(() => readFactoryResolution(bare, { ...MAINNET, runId: "42" })).toThrow(/runId/)
    expect(() => readFactoryResolution(bare, { ...MAINNET, profileId: "prod-v5" })).toThrow(/profileId/)
  })

  it("checks the network against the deploying one, not a literal", () => {
    expect(() => readFactoryResolution(resolution, { network: Network.TESTNET })).toThrow(
      /is for network mainnet, this deploy is testnet/,
    )
    const sandbox = JSON.stringify({ address: FACTORY, kind: "created", network: Network.SANDBOX })
    expect(readFactoryResolution(sandbox, { network: Network.SANDBOX }).address).toBe(FACTORY)
  })

  it("round-trips kind 'none' without any consumer reaching for an address", () => {
    const none = JSON.stringify({ kind: "none", network: Network.MAINNET })
    const parsed = readFactoryResolution(none, MAINNET)
    expect(parsed.kind).toBe("none")
    expect(parsed.address).toBeUndefined()
  })

  it("fails closed on a malformed file, an unknown kind, a zero address, and a contradictory shape", () => {
    expect(() => readFactoryResolution("{}", MAINNET)).toThrow(/is for network undefined/)
    expect(() =>
      readFactoryResolution(
        JSON.stringify({ network: Network.MAINNET, address: FACTORY, kind: "fresh" }),
        MAINNET,
      ),
    ).toThrow(/unknown kind/)
    expect(() =>
      readFactoryResolution(JSON.stringify({ network: Network.MAINNET, kind: "resolved" }), MAINNET),
    ).toThrow(/no address/)
    expect(() =>
      readFactoryResolution(
        JSON.stringify({ network: Network.MAINNET, address: `0x${"0".repeat(40)}`, kind: "resolved" }),
        MAINNET,
      ),
    ).toThrow(/zero address/)
    // A 'none' that also carries an address is a shape no writer produces — reject it rather than
    // silently preferring one field over the other.
    expect(() =>
      readFactoryResolution(
        JSON.stringify({ network: Network.MAINNET, kind: "none", address: FACTORY }),
        MAINNET,
      ),
    ).toThrow(/carries an address/)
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
      waitForTransactionReceipt: async () => ({
        contractAddress: predicted,
        blockNumber: 100n,
        blockHash: "0xblock" as `0x${string}`,
      }),
      getBlockNumber: async () => 100n,
      getBlock: async () => ({ number: 100n }),
      getTransactionReceipt: async () => ({
        contractAddress: predicted,
        blockNumber: 100n,
        blockHash: "0xblock" as `0x${string}`,
      }),
      ...overrides,
    }
  }

  /** Finality is polled, so tests inject a no-op sleep and a short bound. */
  const instant = { sleep: async () => {}, finalityTimeoutMs: 60_000 }

  it("dry mode reports chain, funding, nonce, predictions, and gas without broadcasting", async () => {
    const wallet = { deployContract: vi.fn() }
    const lines: string[] = []
    const result = await provisionMainnetFactory({
      client: provisionClient(),
      wallet,
      deployer: DEPLOYER,
      dryRun: true,
      network: Network.MAINNET,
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
        return {
          contractAddress: predicted,
          blockNumber: 100n,
          blockHash: "0xblock" as `0x${string}`,
        }
      },
    })
    const factory = await provisionMainnetFactory({
      client,
      wallet,
      deployer: DEPLOYER,
      dryRun: false,
      network: Network.MAINNET,
      ...instant,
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
        network: Network.MAINNET,
        ...instant,
        report: () => {},
      }),
    ).rejects.toThrow(/does not match prediction/)
  })

  it("refuses a chain the target network does not declare, before reporting anything", async () => {
    const wallet = { deployContract: vi.fn() }
    const lines: string[] = []
    await expect(
      provisionMainnetFactory({
        client: provisionClient({ getChainId: async () => 31337 }),
        wallet,
        deployer: DEPLOYER,
        dryRun: true,
        network: Network.MAINNET,
        report: (k, v) => lines.push(`${k}=${v}`),
      }),
    ).rejects.toThrow(/serves chain 31337.*mainnet declares 1/)
    expect(lines).toEqual([])
    expect(wallet.deployContract).not.toHaveBeenCalled()
  })

  it("waits for the receipt's block to finalize before handing the address on", async () => {
    const seen: string[] = []
    let finalized = 97n
    const client = provisionClient({
      getBlock: async () => {
        seen.push(`finalized=${finalized}`)
        finalized += 2n
        return { number: finalized }
      },
    })
    const factory = await provisionMainnetFactory({
      client,
      wallet: { deployContract: vi.fn(async () => "0xhash" as `0x${string}`) },
      deployer: DEPLOYER,
      dryRun: false,
      network: Network.MAINNET,
      ...instant,
      report: () => {},
    })
    expect(factory).toBe(predicted)
    // Polled until finalized caught up with the receipt's block 100.
    expect(seen.length).toBeGreaterThan(1)
  })

  it("refuses a reorg: the receipt's block hash must survive finalization", async () => {
    const client = provisionClient({
      getTransactionReceipt: async () => ({
        contractAddress: predicted,
        blockNumber: 100n,
        blockHash: "0xdifferent" as `0x${string}`,
      }),
    })
    await expect(
      provisionMainnetFactory({
        client,
        wallet: { deployContract: vi.fn(async () => "0xhash" as `0x${string}`) },
        deployer: DEPLOYER,
        dryRun: false,
        network: Network.MAINNET,
        ...instant,
        report: () => {},
      }),
    ).rejects.toThrow(/was reorged/)
  })

  it("fails closed when finality never arrives", async () => {
    const client = provisionClient({ getBlock: async () => ({ number: 1n }) })
    await expect(
      provisionMainnetFactory({
        client,
        wallet: { deployContract: vi.fn(async () => "0xhash" as `0x${string}`) },
        deployer: DEPLOYER,
        dryRun: false,
        network: Network.MAINNET,
        sleep: async () => {},
        finalityTimeoutMs: 30_000,
        report: () => {},
      }),
    ).rejects.toThrow(/did not finalize/)
  })

  it("skips the finality wait on sandbox — anvil never advances a finalized tag", async () => {
    const getBlock = vi.fn(async () => ({ number: 1n }))
    const factory = await provisionMainnetFactory({
      client: provisionClient({ getChainId: async () => 31337, getBlock }),
      wallet: { deployContract: vi.fn(async () => "0xhash" as `0x${string}`) },
      deployer: DEPLOYER,
      dryRun: false,
      network: Network.SANDBOX,
      ...instant,
      report: () => {},
    })
    expect(factory).toBe(predicted)
    expect(getBlock).not.toHaveBeenCalled()
  })

  it("guards the broadcast independently of validateFactoryOnChain's own check", async () => {
    // Same client, correct network: the refusal above was about the chain id, not the client.
    const wallet = { deployContract: vi.fn() }
    await expect(
      provisionMainnetFactory({
        client: provisionClient({ getChainId: async () => 31337 }),
        wallet,
        deployer: DEPLOYER,
        dryRun: true,
        network: Network.SANDBOX,
        report: () => {},
      }),
    ).resolves.toBeNull()
  })
})
