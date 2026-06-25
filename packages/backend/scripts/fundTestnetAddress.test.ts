import { mkdtemp, rm, stat } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import type { FundTestnetAddressDeps } from "./fundTestnetAddress.js"
import {
  fundTestnetAddress,
  parseFundCommand,
  parseNonce,
  parseUsdcAmount,
  readRunState,
  runFundTestnetAddress,
  runStatePath,
  writeRunState,
} from "./fundTestnetAddress.js"

const RECIPIENT = `0x${"11".repeat(32)}`
const PRIVATE_KEY = `0x${"01".repeat(32)}` as Hex
const SEED = `0x${"42".repeat(32)}` as Hex
const TX_HASH = `0x${"aa".repeat(32)}` as Hex
const ADDRESSES = {
  token: "0x1000000000000000000000000000000000000001" as Address,
  portal: "0x2000000000000000000000000000000000000002" as Address,
  factory: "0x3000000000000000000000000000000000000003" as Address,
}
const FACTORY_DEPOSIT_ADDRESS = "0x5000000000000000000000000000000000000005" as Address

let tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })))
  tempDirs = []
})

describe("parseUsdcAmount", () => {
  it("converts human USDC to 6-decimal atomics exactly", () => {
    expect(parseUsdcAmount("1", "amount")).toBe(1_000_000n)
    expect(parseUsdcAmount("1.23", "amount")).toBe(1_230_000n)
    expect(parseUsdcAmount("0.000001", "amount")).toBe(1n)
  })

  it("rejects non-positive or over-precision amounts", () => {
    expect(() => parseUsdcAmount("0", "amount")).toThrow(/positive/)
    expect(() => parseUsdcAmount("1.0000001", "amount")).toThrow(/at most 6/)
  })
})

describe("parseNonce", () => {
  it("accepts decimal nonces", () => {
    expect(parseNonce("0")).toBe(0n)
    expect(parseNonce("42")).toBe(42n)
  })

  it("rejects malformed or oversized nonces", () => {
    expect(() => parseNonce("0x2a")).toThrow(/decimal/)
    expect(() => parseNonce("-1")).toThrow(/decimal/)
    expect(() => parseNonce((1n << 59n).toString())).toThrow(/less than or equal/)
  })
})

describe("parseFundCommand", () => {
  it("uses ADDRESS_REGISTRY_URL from the loaded environment", () => {
    const config = parseFundCommand([RECIPIENT, "1", "--yes"], {
      ADDRESS_REGISTRY_URL: "http://localhost:8082",
      FUNDER_MINTER_PRIVATE_KEY: PRIVATE_KEY,
    })

    expect(config.addressRegistryUrl).toBe("http://localhost:8082")
  })

  it("accepts an explicit stealth deposit nonce", () => {
    const config = parseFundCommand([RECIPIENT, "1", "--yes", "--nonce", "42"], {
      FUNDER_MINTER_PRIVATE_KEY: PRIVATE_KEY,
    })

    expect(config.nonce).toBe(42n)
  })

  it("requires explicit opt-in and a client secret for remote relayers", () => {
    expect(() =>
      parseFundCommand([RECIPIENT, "1", "--relayerUrl", "https://relayer.staging.zk.money"], {
        FUNDER_MINTER_PRIVATE_KEY: PRIVATE_KEY,
      }),
    ).toThrow(/allowRemoteRelayer/)

    expect(() =>
      parseFundCommand(
        [
          RECIPIENT,
          "1",
          "--relayerUrl",
          "https://relayer.staging.zk.money",
          "--allowRemoteRelayer",
        ],
        { FUNDER_MINTER_PRIVATE_KEY: PRIVATE_KEY },
      ),
    ).toThrow(/RELAYER_CLIENT_SECRET/)

    const config = parseFundCommand(
      [RECIPIENT, "1", "--relayerUrl", "https://relayer.staging.zk.money", "--allowRemoteRelayer"],
      {
        FUNDER_MINTER_PRIVATE_KEY: PRIVATE_KEY,
        EXPO_PUBLIC_RELAYER_CLIENT_SECRET: "dev-secret",
      },
    )

    expect(config.relayerUrl).toBe("https://relayer.staging.zk.money")
    expect(config.relayerHeaders).toEqual({ "X-Obsidion-Client": "dev-secret" })
  })
})

describe("fundTestnetAddress", () => {
  it("mints, sweeps, logs progress, and deletes the run file on success", async () => {
    const stateDir = await tempStateDir()
    const deps = makeDeps()

    await fundTestnetAddress([...args(stateDir), "--nonce", "42"], deps)

    expect(deps.checkRelayerHealth).toHaveBeenCalledWith("http://127.0.0.1:3457", undefined, {})
    expect(deps.deriveFundingDeposit).toHaveBeenCalledWith(
      expect.objectContaining({ nonce: 42n }),
    )
    expect(deps.readL1UsdcBalance).toHaveBeenCalledWith(
      expect.objectContaining({
        token: ADDRESSES.token,
        owner: FACTORY_DEPOSIT_ADDRESS,
        l1RpcUrl: expect.any(String),
      }),
    )
    expect(deps.mintL1Usdc).toHaveBeenCalledWith(
      expect.objectContaining({
        token: ADDRESSES.token,
        to: FACTORY_DEPOSIT_ADDRESS,
        amountAtomic: 1_000_000n,
        privateKey: PRIVATE_KEY,
      }),
    )
    expect(deps.readRelayerDepositBalance).toHaveBeenCalledWith(
      "http://127.0.0.1:3457",
      FACTORY_DEPOSIT_ADDRESS,
      undefined,
      {},
    )
    expect(deps.sweepAndAwait).toHaveBeenCalledWith(
      expect.objectContaining({
        relayerUrl: "http://127.0.0.1:3457",
        relayerHeaders: {},
        body: expect.objectContaining({
          expectedDepositAddress: FACTORY_DEPOSIT_ADDRESS,
        }),
        existingJobId: undefined,
      }),
    )
    await expect(readRunState(stateDir)).resolves.toBeNull()
    expect(deps.logs.join("\n")).toContain("Done: relayer job completed")
    expect(deps.logs.join("\n")).toContain(`Factory deposit address: ${FACTORY_DEPOSIT_ADDRESS}`)
    expect(deps.logs.join("\n")).toContain("Nonce:     42")
    expect(deps.logs.join("\n")).toContain("Relayer deposit balance: 1 USDC")
    expect(deps.logs.join("\n")).not.toContain("Local bytecode prediction")
  })

  it("aborts before probing balances when the factory address already has bytecode", async () => {
    const stateDir = await tempStateDir()
    const deps = makeDeps({
      hasL1Bytecode: vi.fn(async () => true),
    })

    await expect(fundTestnetAddress(args(stateDir), deps)).rejects.toThrow(/already has bytecode/)

    expect(deps.readL1UsdcBalance).not.toHaveBeenCalled()
    expect(deps.mintL1Usdc).not.toHaveBeenCalled()
    expect(deps.sweepAndAwait).not.toHaveBeenCalled()
  })

  it("resumes a funded run without minting again", async () => {
    const stateDir = await tempStateDir()
    await writeRunState(stateDir, {
      seed: SEED,
      nonce: "7",
      recipient: RECIPIENT,
      amountAtomic: "1000000",
      jobId: "old-job",
      createdAt: "2026-06-24T00:00:00.000Z",
    })
    const deps = makeDeps({
      readL1UsdcBalance: vi.fn(async () => 1_000_000n),
    })

    await fundTestnetAddress(args(stateDir), deps)

    expect(deps.mintL1Usdc).not.toHaveBeenCalled()
    expect(deps.sweepAndAwait).toHaveBeenCalledWith(
      expect.objectContaining({ existingJobId: "old-job" }),
    )
    await expect(readRunState(stateDir)).resolves.toBeNull()
  })

  it("rejects a resume when an explicit nonce does not match the existing run", async () => {
    const stateDir = await tempStateDir()
    await writeRunState(stateDir, {
      seed: SEED,
      nonce: "7",
      recipient: RECIPIENT,
      amountAtomic: "1000000",
      jobId: "old-job",
      createdAt: "2026-06-24T00:00:00.000Z",
    })
    const deps = makeDeps()

    await expect(fundTestnetAddress([...args(stateDir), "--nonce", "8"], deps)).rejects.toThrow(
      /nonce 7/,
    )
    expect(deps.checkRelayerHealth).not.toHaveBeenCalled()
  })

  it("resumes a pre-mint crash and mints once", async () => {
    const stateDir = await tempStateDir()
    await writeRunState(stateDir, {
      seed: SEED,
      nonce: "7",
      recipient: RECIPIENT,
      amountAtomic: "1000000",
      createdAt: "2026-06-24T00:00:00.000Z",
    })
    const deps = makeDeps()

    await fundTestnetAddress(args(stateDir), deps)

    expect(deps.mintL1Usdc).toHaveBeenCalledTimes(1)
  })

  it("aborts before sweeping when the relayer does not see the funded balance", async () => {
    const stateDir = await tempStateDir()
    const deps = makeDeps({
      readRelayerDepositBalance: vi.fn(async () => 0n),
      sleep: vi.fn(async () => {}),
    })

    await expect(
      fundTestnetAddress([...args(stateDir), "--relayerBalanceTimeout", "0.001"], deps),
    ).rejects.toThrow(/different L1 token\/portal\/factory/)

    expect(deps.mintL1Usdc).toHaveBeenCalledTimes(1)
    expect(deps.sweepAndAwait).not.toHaveBeenCalled()
  })

  it("waits for the relayer to observe the funded balance before sweeping", async () => {
    const stateDir = await tempStateDir()
    const deps = makeDeps({
      readRelayerDepositBalance: vi
        .fn()
        .mockResolvedValueOnce(0n)
        .mockResolvedValueOnce(1_000_000n),
      sleep: vi.fn(async () => {}),
    })

    await fundTestnetAddress(args(stateDir), deps)

    expect(deps.readRelayerDepositBalance).toHaveBeenCalledTimes(2)
    expect(deps.sleep).toHaveBeenCalled()
    expect(deps.sweepAndAwait).toHaveBeenCalled()
    expect(deps.logs.join("\n")).toContain("waiting for funding visibility")
  })

  it("rejects invalid inputs before resolving, probing, or minting", async () => {
    const stateDir = await tempStateDir()

    for (const badArgs of [
      ["aztec1wrong", "1", "--yes", "--stateDir", stateDir, "--funderPrivateKey", PRIVATE_KEY],
      [
        RECIPIENT,
        "2",
        "--yes",
        "--maxMintUsdc",
        "1",
        "--stateDir",
        stateDir,
        "--funderPrivateKey",
        PRIVATE_KEY,
      ],
      [
        RECIPIENT,
        "1",
        "--yes",
        "--relayerUrl",
        "http://127.999.999.999:3457",
        "--stateDir",
        stateDir,
        "--funderPrivateKey",
        PRIVATE_KEY,
      ],
      [
        RECIPIENT,
        "1",
        "--yes",
        "--relayerUrl",
        "https://example.com",
        "--stateDir",
        stateDir,
        "--funderPrivateKey",
        PRIVATE_KEY,
      ],
      [
        RECIPIENT,
        "1",
        "--yes",
        "--relayerUrl",
        "http://relayer.staging.zk.money",
        "--allowRemoteRelayer",
        "--relayerClientSecret",
        "dev-secret",
        "--stateDir",
        stateDir,
        "--funderPrivateKey",
        PRIVATE_KEY,
      ],
      [RECIPIENT, "1", "--yes", "--stateDir", stateDir],
    ]) {
      const deps = makeDeps()
      await expect(fundTestnetAddress(badArgs, deps)).rejects.toThrow()
      expect(deps.resolveL1Addresses).not.toHaveBeenCalled()
      expect(deps.checkRelayerHealth).not.toHaveBeenCalled()
      expect(deps.mintL1Usdc).not.toHaveBeenCalled()
    }
  })

  it("aborts before minting when confirmation is declined", async () => {
    const stateDir = await tempStateDir()
    const deps = makeDeps({ confirm: vi.fn(async () => false) })

    await expect(
      fundTestnetAddress(
        args(stateDir).filter((arg) => arg !== "--yes"),
        deps,
      ),
    ).rejects.toThrow(/Aborted/)

    expect(deps.checkRelayerHealth).not.toHaveBeenCalled()
    expect(deps.mintL1Usdc).not.toHaveBeenCalled()
  })

  it("aborts before minting when the relayer health probe fails", async () => {
    const stateDir = await tempStateDir()
    const deps = makeDeps({
      checkRelayerHealth: vi.fn(async () => {
        throw new Error("offline")
      }),
    })

    await expect(fundTestnetAddress(args(stateDir), deps)).rejects.toThrow(/offline/)

    expect(deps.readL1UsdcBalance).not.toHaveBeenCalled()
    expect(deps.mintL1Usdc).not.toHaveBeenCalled()
  })

  it("sends the staging relayer header to health and sweep calls", async () => {
    const stateDir = await tempStateDir()
    const deps = makeDeps()

    await fundTestnetAddress(
      [
        ...args(stateDir),
        "--relayerUrl",
        "https://relayer.staging.zk.money",
        "--allowRemoteRelayer",
        "--relayerClientSecret",
        "dev-secret",
      ],
      deps,
    )

    expect(deps.checkRelayerHealth).toHaveBeenCalledWith(
      "https://relayer.staging.zk.money",
      undefined,
      { "X-Obsidion-Client": "dev-secret" },
    )
    expect(deps.sweepAndAwait).toHaveBeenCalledWith(
      expect.objectContaining({
        relayerUrl: "https://relayer.staging.zk.money",
        relayerHeaders: { "X-Obsidion-Client": "dev-secret" },
      }),
    )
    expect(deps.readRelayerDepositBalance).toHaveBeenCalledWith(
      "https://relayer.staging.zk.money",
      FACTORY_DEPOSIT_ADDRESS,
      undefined,
      { "X-Obsidion-Client": "dev-secret" },
    )
  })

  it("keeps interrupted run state private and avoids secret logs", async () => {
    const stateDir = await tempStateDir()
    const deps = makeDeps({
      sweepAndAwait: vi.fn(async (options) => {
        await options.onJobId?.("job-1")
        throw new Error(`failed with ${options.body.sharedSecret}`)
      }),
    })

    await expect(fundTestnetAddress(args(stateDir), deps)).rejects.toThrow()

    const dirMode = (await stat(stateDir)).mode & 0o777
    const fileMode = (await stat(runStatePath(stateDir))).mode & 0o777
    const state = await readRunState(stateDir)
    const logText = deps.logs.join("\n")

    expect(dirMode).toBe(0o700)
    expect(fileMode).toBe(0o600)
    expect(state?.seed).toBe(SEED)
    expect(logText).not.toContain(SEED)
    expect(logText).not.toContain(PRIVATE_KEY)
    expect(logText).not.toContain("sharedSecret")
  })

  it("scrubs thrown errors in the direct runner", async () => {
    const stateDir = await tempStateDir()
    const errors: string[] = []
    const deps = makeDeps({
      error: (line: string) => errors.push(line),
      sweepAndAwait: vi.fn(async (options) => {
        throw new Error(`failed with ${options.body.sharedSecret}`)
      }),
    })

    await expect(runFundTestnetAddress(args(stateDir), deps)).resolves.toBe(1)

    expect(errors.join("\n")).toContain("0x[redacted]")
    expect(errors.join("\n")).not.toMatch(/0x[0-9a-fA-F]{64}/)
  })
})

function args(stateDir: string): string[] {
  return [RECIPIENT, "1", "--yes", "--stateDir", stateDir, "--funderPrivateKey", PRIVATE_KEY]
}

async function tempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "obsidion-funder-test-"))
  tempDirs.push(dir)
  return join(dir, "state")
}

function makeDeps(overrides: Partial<TestDeps> = {}): TestDeps {
  const logs: string[] = []
  const deps: TestDeps = {
    logs,
    env: {},
    log: (line: string) => logs.push(line),
    resolveL1Addresses: vi.fn(async () => ADDRESSES),
      deriveFundingDeposit: vi.fn((input) => ({
        depositAddress: FACTORY_DEPOSIT_ADDRESS,
        salt: `0x${"66".repeat(32)}`,
        recipientHash: `0x${"77".repeat(32)}`,
        refundAddress: "0x4000000000000000000000000000000000000004",
        ephemeralPublicKey: `0x${"99".repeat(33)}`,
        recipient: input.recipient,
        sharedSecret: `0x${"88".repeat(32)}`,
        nonce: input.nonce ?? 0n,
      })),
    checkRelayerHealth: vi.fn(async () => {}),
    assertFundingDepositMatchesFactory: vi.fn(async () => FACTORY_DEPOSIT_ADDRESS),
      hasL1Bytecode: vi.fn(async () => false),
    readL1UsdcBalance: vi.fn(async () => 0n),
    mintL1Usdc: vi.fn(async () => ({ txHash: TX_HASH })),
      readRelayerDepositBalance: vi.fn(async () => 1_000_000n),
      sleep: vi.fn(async () => {}),
    sweepAndAwait: vi.fn(async (options) => {
      await options.onJobId?.("job-1")
      await options.onProgress?.({ jobId: "job-1", status: "done" })
      return { jobId: "job-1" }
    }),
    randomSeed: () => SEED,
  }
  return Object.assign(deps, overrides)
}

interface TestDeps extends FundTestnetAddressDeps {
  logs: string[]
  resolveL1Addresses: ReturnType<typeof vi.fn>
  deriveFundingDeposit: ReturnType<typeof vi.fn>
  checkRelayerHealth: ReturnType<typeof vi.fn>
  assertFundingDepositMatchesFactory: ReturnType<typeof vi.fn>
  hasL1Bytecode: ReturnType<typeof vi.fn>
  readL1UsdcBalance: ReturnType<typeof vi.fn>
  mintL1Usdc: ReturnType<typeof vi.fn>
  readRelayerDepositBalance: ReturnType<typeof vi.fn>
  sleep: ReturnType<typeof vi.fn>
  sweepAndAwait: ReturnType<typeof vi.fn>
}
