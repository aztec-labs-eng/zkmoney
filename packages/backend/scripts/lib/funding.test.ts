import { describe, expect, it, vi } from "vitest"
import type { FetchFunction } from "@obsidion/core/types"
import type { Address, Hex } from "viem"
import {
  assertFundingDepositMatchesFactory,
  deriveFundingDeposit,
  hasL1Bytecode,
  independentDepositAddress,
  mintL1Usdc,
  readL1UsdcBalance,
  resolveFactoryDepositAddress,
  resolveFactorySalt,
  resolveFundingL1Addresses,
  scrubSecrets,
  sweepAndAwait,
  toSweepRequestBody,
  type FundingPublicClient,
  type FundingWalletClient,
  type SweepJobResponse,
} from "./funding.js"

const ADDRESSES = {
  token: "0x1000000000000000000000000000000000000001",
  portal: "0x2000000000000000000000000000000000000002",
  factory: "0x3000000000000000000000000000000000000003",
} as const
const FACTORY_DEPOSIT_ADDRESS = "0x5000000000000000000000000000000000000005" as Address
const MANIFEST_TOKEN = "0x9000000000000000000000000000000000000009"
const MANIFEST_PORTAL = "0x8000000000000000000000000000000000000008"
const RECIPIENT = `0x${"11".repeat(32)}`
const SEED = `0x${"42".repeat(32)}` as Hex

describe("resolveFundingL1Addresses", () => {
  it("uses live oxide token and portal with the registry factory", async () => {
    const fetchFunction = jsonFetch({
      "https://oxide.example/staging.json": oxideManifest(),
      "https://registry.example/addresses": {
        l1Addresses: {
          testnet: {
            token: ADDRESSES.token,
            portal: ADDRESSES.portal,
            factory: ADDRESSES.factory,
          },
        },
      },
    })

    await expect(
      resolveFundingL1Addresses({
        addressRegistryUrl: "https://registry.example/addresses",
        fetchFunction,
        oxideEnvProfile: {
          manifestUrl: "https://oxide.example/staging.json",
          version: "v4",
        },
      }),
    ).resolves.toEqual({
      token: MANIFEST_TOKEN,
      portal: MANIFEST_PORTAL,
      factory: ADDRESSES.factory,
    })
  })
})

describe("deriveFundingDeposit", () => {
  it("derives a deterministic sweep tuple for a foreign recipient", () => {
    const first = deriveFundingDeposit({
      recipient: RECIPIENT,
      seed: SEED,
      addresses: ADDRESSES,
      nonce: 7n,
    })
    const second = deriveFundingDeposit({
      recipient: RECIPIENT,
      seed: SEED,
      addresses: ADDRESSES,
      nonce: 7n,
    })

    expect(second).toEqual(first)
    expect(first.depositAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(first.salt).toMatch(/^0x[0-9a-f]{64}$/)
    expect(first.recipientHash).toMatch(/^0x[0-9a-f]{64}$/)
    expect(first.ephemeralPublicKey).toMatch(/^0x[0-9a-f]{66}$/)
    expect(first.sharedSecret).toMatch(/^0x[0-9a-f]{64}$/)
    expect(first.recipient).toBe(RECIPIENT)
  })

  it("matches an independent CREATE2 computation from the returned fields", () => {
    const deposit = deriveFundingDeposit({
      recipient: RECIPIENT,
      seed: SEED,
      addresses: ADDRESSES,
      nonce: 8n,
    })

    expect(
      independentDepositAddress({
        ...ADDRESSES,
        salt: deposit.salt,
        recipientHash: deposit.recipientHash,
        refundAddress: deposit.refundAddress,
      }),
    ).toBe(deposit.depositAddress)
  })

  it("rejects malformed target addresses", () => {
    expect(() =>
      deriveFundingDeposit({
        recipient: "aztec1not-supported-by-current-sdk",
        seed: SEED,
        addresses: ADDRESSES,
      }),
    ).toThrow(/0x-prefixed 32-byte hex/)
  })
})

describe("assertFundingDepositMatchesFactory", () => {
  it("accepts a deposit tuple that matches local and on-chain factory math", async () => {
    const deposit = deriveFundingDeposit({
      recipient: RECIPIENT,
      seed: SEED,
      addresses: ADDRESSES,
      nonce: 7n,
    })
    const publicClient = mockPublicClient({
      factoryDepositAddress: deposit.depositAddress,
      factorySalt: deposit.salt,
    })

    await expect(
      assertFundingDepositMatchesFactory({
        addresses: ADDRESSES,
        deposit,
        publicClient,
      }),
    ).resolves.toBe(deposit.depositAddress)

    expect(publicClient.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: "computeSalt" }),
    )
  })

  it("returns the factory address when local bytecode predicts a different deposit address", async () => {
    const deposit = deriveFundingDeposit({
      recipient: RECIPIENT,
      seed: SEED,
      addresses: ADDRESSES,
      nonce: 7n,
    })
    const publicClient = mockPublicClient({
      factoryDepositAddress: FACTORY_DEPOSIT_ADDRESS,
      factorySalt: deposit.salt,
    })

    await expect(
      assertFundingDepositMatchesFactory({
        addresses: ADDRESSES,
        deposit,
        publicClient,
      }),
    ).resolves.toBe(FACTORY_DEPOSIT_ADDRESS)
  })
})

describe("resolveFactorySalt", () => {
  it("reads salt from the deployed factory", async () => {
    const deposit = deriveFundingDeposit({
      recipient: RECIPIENT,
      seed: SEED,
      addresses: ADDRESSES,
      nonce: 7n,
    })
    const publicClient = mockPublicClient({ factorySalt: deposit.salt })

    await expect(
      resolveFactorySalt({
        addresses: ADDRESSES,
        deposit,
        publicClient,
      }),
    ).resolves.toBe(deposit.salt)
  })
})

describe("mintL1Usdc", () => {
  it("asks the on-chain factory for the deployable deposit address", async () => {
    const publicClient = mockPublicClient({ factoryDepositAddress: FACTORY_DEPOSIT_ADDRESS })
    const deposit = deriveFundingDeposit({
      recipient: RECIPIENT,
      seed: SEED,
      addresses: ADDRESSES,
      nonce: 7n,
    })

    await expect(
      resolveFactoryDepositAddress({
        addresses: ADDRESSES,
        deposit,
        publicClient,
      }),
    ).resolves.toBe(FACTORY_DEPOSIT_ADDRESS)

    expect(publicClient.readContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: ADDRESSES.factory,
        functionName: "computeAddress",
        args: [
          deposit.salt,
          deposit.recipientHash,
          deposit.refundAddress,
          ADDRESSES.token,
          ADDRESSES.portal,
        ],
      }),
    )
  })

  it("checks Sepolia, confirms minter status, mints, and waits for the receipt", async () => {
    const publicClient = mockPublicClient()
    const walletClient = mockWalletClient()

    await expect(
      mintL1Usdc({
        token: ADDRESSES.token,
        to: ADDRESSES.factory,
        amountAtomic: 1_000_000n,
        privateKey: `0x${"01".repeat(32)}`,
        publicClient,
        walletClient,
      }),
    ).resolves.toEqual({ txHash: `0x${"aa".repeat(32)}` })

    expect(publicClient.getChainId).toHaveBeenCalled()
    expect(publicClient.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: "minters", args: [walletClient.account.address] }),
    )
    expect(walletClient.writeContract).toHaveBeenCalledWith(
      expect.objectContaining({
        functionName: "mint",
        args: [ADDRESSES.factory, 1_000_000n],
      }),
    )
    expect(publicClient.waitForTransactionReceipt).toHaveBeenCalledWith({
      hash: `0x${"aa".repeat(32)}`,
    })
  })

  it("refuses a non-Sepolia client before minting", async () => {
    const publicClient = mockPublicClient({ chainId: 31337 })
    const walletClient = mockWalletClient()

    await expect(
      mintL1Usdc({
        token: ADDRESSES.token,
        to: ADDRESSES.factory,
        amountAtomic: 1_000_000n,
        privateKey: `0x${"01".repeat(32)}`,
        publicClient,
        walletClient,
      }),
    ).rejects.toThrow(/Expected Sepolia/)
    expect(walletClient.writeContract).not.toHaveBeenCalled()
  })

  it("surfaces an unregistered minter actionably", async () => {
    const publicClient = mockPublicClient({ minter: false })
    const walletClient = mockWalletClient()

    await expect(
      mintL1Usdc({
        token: ADDRESSES.token,
        to: ADDRESSES.factory,
        amountAtomic: 1_000_000n,
        privateKey: `0x${"01".repeat(32)}`,
        publicClient,
        walletClient,
      }),
    ).rejects.toThrow(/addMinter/)
    expect(walletClient.writeContract).not.toHaveBeenCalled()
  })

  it("reads balances only after the chain check", async () => {
    const publicClient = mockPublicClient({ balance: 123n })
    await expect(
      readL1UsdcBalance({
        token: ADDRESSES.token,
        owner: ADDRESSES.factory,
        publicClient,
      }),
    ).resolves.toBe(123n)
    expect(publicClient.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: "balanceOf", args: [ADDRESSES.factory] }),
    )
  })
})

describe("hasL1Bytecode", () => {
  it("checks whether an L1 address already has deployed code", async () => {
    const publicClient = mockPublicClient({ code: "0x1234" as Hex })

    await expect(hasL1Bytecode({ address: FACTORY_DEPOSIT_ADDRESS, publicClient })).resolves.toBe(
      true,
    )
    expect(publicClient.getCode).toHaveBeenCalledWith({ address: FACTORY_DEPOSIT_ADDRESS })
  })

  it("treats empty code as undeployed", async () => {
    const publicClient = mockPublicClient({ code: "0x" as Hex })

    await expect(hasL1Bytecode({ address: FACTORY_DEPOSIT_ADDRESS, publicClient })).resolves.toBe(
      false,
    )
  })
})

describe("sweepAndAwait", () => {
  const deposit = deriveFundingDeposit({
    recipient: RECIPIENT,
    seed: SEED,
    addresses: ADDRESSES,
    nonce: 9n,
  })
  const body = toSweepRequestBody(deposit)

  it("builds the relayer sweep body without expectedDepositAddress by default", () => {
    expect(body).toEqual({
      salt: deposit.salt,
      recipientHash: deposit.recipientHash,
      refundAddress: deposit.refundAddress,
      recipient: deposit.recipient,
      sharedSecret: deposit.sharedSecret,
    })
    expect(body).not.toHaveProperty("expectedDepositAddress")
    expect(body).not.toHaveProperty("ephemeralPubKey")
  })

  it("includes expectedDepositAddress when supplied", () => {
    expect(toSweepRequestBody(deposit, FACTORY_DEPOSIT_ADDRESS)).toEqual({
      ...body,
      expectedDepositAddress: FACTORY_DEPOSIT_ADDRESS,
    })
  })

  it("posts a sweep and resolves when the job reaches done", async () => {
    const fetchFunction = sweepFetch([
      { status: "pending" },
      { status: "running", phase: "claiming" },
      { status: "done", result: { claimAlreadyNullified: true } },
    ])
    const progress: string[] = []

    await expect(
      sweepAndAwait({
        relayerUrl: "http://127.0.0.1:3457",
        body,
        fetchFunction,
        sleep: async () => {},
        onProgress: (job) => {
          progress.push(`${job.status}:${job.phase ?? ""}`)
        },
      }),
    ).resolves.toEqual({
      jobId: "job-1",
      result: { claimAlreadyNullified: true },
    })

    expect(progress).toEqual(["pending:", "running:claiming", "done:"])
  })

  it("sends relayer headers on sweep post and job polls", async () => {
    const calls: RequestInit[] = []
    const fetchFunction = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init ?? {})
      if (init?.method === "POST") {
        return Response.json({ jobId: "job-1", status: "pending" })
      }
      return Response.json({ status: "done" })
    }) as FetchFunction

    await expect(
      sweepAndAwait({
        relayerUrl: "https://relayer.staging.zk.money",
        relayerHeaders: { "X-Obsidion-Client": "dev-secret" },
        body,
        fetchFunction,
        sleep: async () => {},
      }),
    ).resolves.toEqual({ jobId: "job-1", result: undefined })

    expect(calls[0]?.headers).toMatchObject({
      "Content-Type": "application/json",
      "X-Obsidion-Client": "dev-secret",
    })
    expect(calls[1]?.headers).toMatchObject({ "X-Obsidion-Client": "dev-secret" })
  })

  it("polls an existing job before posting a replacement", async () => {
    const calls: string[] = []
    const fetchFunction = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(input)}`)
      if (String(input).endsWith("/sweep/old-job")) {
        return new Response(JSON.stringify({ error: "missing" }), { status: 404 })
      }
      if (init?.method === "POST") {
        return Response.json({ jobId: "job-1", status: "pending" })
      }
      return Response.json({ status: "done" })
    }) as FetchFunction

    await expect(
      sweepAndAwait({
        relayerUrl: "http://127.0.0.1:3457",
        body,
        existingJobId: "old-job",
        fetchFunction,
        sleep: async () => {},
      }),
    ).resolves.toEqual({ jobId: "job-1", result: undefined })

    expect(calls[0]).toContain("/sweep/old-job")
    expect(calls[1]).toBe("POST http://127.0.0.1:3457/sweep")
  })

  it("posts a replacement when the stored job already failed", async () => {
    const calls: string[] = []
    const fetchFunction = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(input)}`)
      if (String(input).endsWith("/sweep/old-job")) {
        return Response.json({ status: "failed", error: "old config mismatch" })
      }
      if (init?.method === "POST") {
        return Response.json({ jobId: "job-2", status: "pending" })
      }
      return Response.json({ status: "done" })
    }) as FetchFunction

    await expect(
      sweepAndAwait({
        relayerUrl: "http://127.0.0.1:3457",
        body,
        existingJobId: "old-job",
        fetchFunction,
        sleep: async () => {},
      }),
    ).resolves.toEqual({ jobId: "job-2", result: undefined })

    expect(calls[0]).toContain("/sweep/old-job")
    expect(calls[1]).toBe("POST http://127.0.0.1:3457/sweep")
  })

  it("scrubs failed relayer errors", async () => {
    const fetchFunction = sweepFetch([
      {
        status: "failed",
        error: `claim rejected sharedSecret=${body.sharedSecret} seed=${"ab".repeat(32)}`,
      },
    ])

    await expect(
      sweepAndAwait({
        relayerUrl: "http://127.0.0.1:3457",
        body,
        fetchFunction,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/0x\[redacted\]/)

    try {
      await sweepAndAwait({
        relayerUrl: "http://127.0.0.1:3457",
        body,
        fetchFunction: sweepFetch([{ status: "failed", error: body.sharedSecret }]),
        sleep: async () => {},
      })
    } catch (error) {
      expect(String(error)).not.toContain(body.sharedSecret)
    }
  })

  it("times out without returning false success", async () => {
    let tick = 0
    await expect(
      sweepAndAwait({
        relayerUrl: "http://127.0.0.1:3457",
        body,
        fetchFunction: sweepFetch([{ status: "running", phase: "claiming" }], true),
        timeoutMs: 1_500,
        sleep: async () => {},
        now: () => tick++ * 1_000,
      }),
    ).rejects.toThrow(/Timed out/)
  })
})

describe("scrubSecrets", () => {
  it("redacts long hex secrets", () => {
    const value = `failed with 0x${"ff".repeat(32)} and ${"aa".repeat(32)}`
    expect(scrubSecrets(value)).toBe("failed with 0x[redacted] and [redacted-hex]")
  })
})

function mockPublicClient(
  options: {
    chainId?: number
    balance?: bigint
    minter?: boolean
    factoryDepositAddress?: Address
    factorySalt?: Hex
    code?: Hex
  } = {},
) {
  return {
    getChainId: vi.fn(async () => options.chainId ?? 11155111),
    getCode: vi.fn(async () => options.code ?? "0x"),
    readContract: vi.fn(async (args) => {
      if (args.functionName === "balanceOf") return options.balance ?? 0n
      if (args.functionName === "minters") return options.minter ?? true
      if (args.functionName === "computeAddress") {
        return options.factoryDepositAddress ?? FACTORY_DEPOSIT_ADDRESS
      }
      if (args.functionName === "computeSalt") {
        return options.factorySalt ?? `0x${"55".repeat(32)}`
      }
      throw new Error(`unexpected read ${args.functionName}`)
    }),
    waitForTransactionReceipt: vi.fn(async () => ({})),
  } as unknown as FundingPublicClient
}

function mockWalletClient() {
  return {
    account: { address: "0x4000000000000000000000000000000000000004" as Address },
    writeContract: vi.fn(async () => `0x${"aa".repeat(32)}` as Hex),
  } satisfies FundingWalletClient
}

function sweepFetch(responses: SweepJobResponse[], repeatLast = false): FetchFunction {
  let index = 0
  return vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      return Response.json({ jobId: "job-1", status: "pending" })
    }
    const response = responses[index] ?? (repeatLast ? responses.at(-1) : undefined)
    index++
    if (!response) throw new Error("unexpected poll")
    return Response.json(response)
  }) as FetchFunction
}

function jsonFetch(responses: Record<string, unknown>): FetchFunction {
  return vi.fn(async (input: RequestInfo | URL) => {
    const response = responses[String(input)]
    if (!response) return Response.json({ error: "not found" }, { status: 404 })
    return Response.json(response)
  }) as FetchFunction
}

function oxideManifest(): unknown {
  return {
    schemaVersion: "2",
    versions: {
      v4: {
        current: {
          version: "v4",
          gitSha: "0123456789abcdef0123456789abcdef01234567",
          timestamp: "2026-06-24T00:00:00.000Z",
          portal: MANIFEST_PORTAL,
          l2Token: `0x${"12".repeat(32)}`,
          token: MANIFEST_TOKEN,
          pcr0: "aa".repeat(48),
          enclaveUrl: "https://oxide.example/rpc",
          rollupVersion: "4127419662",
        },
        history: [],
      },
    },
  }
}
