/**
 * The factory decision guards ClaimFPC's immutable config and mainnet onboarding: a wrong branch
 * here binds a factory nothing deploys through, or CREATE-mints a duplicate that splits the
 * consumers.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { L1_CHAIN_ID, Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  ALLOW_MAINNET_FACTORY_DEPLOY_ENV,
  resolveAccountFactoryForDeploy,
} from "../src/l1AccountFactory.js"

const L1 = (n: number) => ("0x" + n.toString(16).padStart(40, "0")) as Hex
const RECORDED = L1(0xfac)
const FRESH = L1(0xf4e5)
const TUPLE_FACTORY = L1(0x7091e)
const VERSION = "9.9.9"

const tuple = (overrides: Partial<OxideEnvTuple> = {}) =>
  ({
    registry: L1(0x4e6),
    accountFactory: TUPLE_FACTORY,
    l2Token: "0x" + "22".repeat(32),
    ...overrides,
  } as OxideEnvTuple)

/** A client whose calls fail loudly unless the test arms them. */
const deadClient = () => ({
  getChainId: vi.fn<() => Promise<number>>().mockRejectedValue(new Error("getChainId called")),
  getCode: vi
    .fn<(args: { address: Hex }) => Promise<Hex | undefined>>()
    .mockRejectedValue(new Error("getCode called")),
})

const liveClient = (chainId: number, code: Hex | undefined = "0x6080") => ({
  getChainId: vi.fn<() => Promise<number>>().mockResolvedValue(chainId),
  getCode: vi.fn<(args: { address: Hex }) => Promise<Hex | undefined>>().mockResolvedValue(code),
})

let dir: string
let registryPath: string

const seed = (registry: unknown) => writeFileSync(registryPath, JSON.stringify(registry))
const readAll = () => JSON.parse(readFileSync(registryPath, "utf8"))

const base = (over: Partial<Parameters<typeof resolveAccountFactoryForDeploy>[0]> = {}) => ({
  network: Network.MAINNET,
  tuple: tuple({ accountFactory: undefined }),
  registryPath,
  version: VERSION,
  expectedChainId: L1_CHAIN_ID.MAINNET,
  l1RpcUrl: "http://unused.invalid",
  l1FunderKey: ("0x" + "11".repeat(32)) as Hex,
  l1: liveClient(L1_CHAIN_ID.MAINNET),
  deployFactory: vi.fn<() => Promise<Hex>>().mockResolvedValue(FRESH),
  ...over,
})

beforeEach(() => {
  delete process.env.REGISTRY_S3_BUCKET
  delete process.env[ALLOW_MAINNET_FACTORY_DEPLOY_ENV]
  dir = mkdtempSync(join(tmpdir(), "l1-account-factory-"))
  registryPath = join(dir, "deployed-contracts.json")
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("off mainnet", () => {
  it("returns the manifest factory without touching the registry or the chain", async () => {
    const result = await resolveAccountFactoryForDeploy(
      base({
        network: Network.TESTNET,
        tuple: tuple(),
        l1: deadClient(),
        registryPath: join(dir, "does-not-exist.json"),
      }),
    )
    expect(result).toEqual({ factory: TUPLE_FACTORY, provisioned: false })
  })

  it.each([["registry"], ["accountFactory"], ["l2Token"]])(
    "requires the manifest %s",
    async (field) => {
      await expect(
        resolveAccountFactoryForDeploy(
          base({ network: Network.TESTNET, tuple: tuple({ [field]: undefined }) }),
        ),
      ).rejects.toThrow(/oxide manifest lacks registry \/ accountFactory \/ l2Token/)
    },
  )
})

describe("mainnet", () => {
  it.each([["registry"], ["l2Token"]])(
    "still requires the manifest %s (but never its factory)",
    async (field) => {
      await expect(
        resolveAccountFactoryForDeploy(base({ tuple: tuple({ [field]: undefined }) })),
      ).rejects.toThrow(/oxide manifest lacks registry \/ l2Token/)
    },
  )

  it("reuses the recorded factory and ignores a non-zero manifest factory", async () => {
    seed({ l1Addresses: { mainnet: { factory: RECORDED } } })
    const opts = base({ tuple: tuple() }) // manifest carries a factory; mainnet must not use it
    const result = await resolveAccountFactoryForDeploy(opts)
    expect(result).toEqual({ factory: RECORDED, provisioned: false })
    expect(opts.deployFactory).not.toHaveBeenCalled()
    expect(readAll()).toEqual({ l1Addresses: { mainnet: { factory: RECORDED } } })
  })

  it("refuses a live chain id that is not mainnet, before any other call", async () => {
    const l1 = liveClient(11155111)
    await expect(resolveAccountFactoryForDeploy(base({ l1 }))).rejects.toThrow(
      /reports chain id 11155111/,
    )
    expect(l1.getCode).not.toHaveBeenCalled()
  })

  it("refuses an override that disagrees with the live chain id", async () => {
    await expect(
      resolveAccountFactoryForDeploy(base({ expectedChainId: 11155111 })),
    ).rejects.toThrow(/resolved override 11155111/)
  })

  it.each([
    ["empty code", () => liveClient(L1_CHAIN_ID.MAINNET, "0x" as Hex)],
    [
      "no code",
      () => {
        const client = liveClient(L1_CHAIN_ID.MAINNET)
        client.getCode.mockResolvedValue(undefined)
        return client
      },
    ],
  ])("refuses a recorded factory with %s", async (_label, makeClient) => {
    seed({ l1Addresses: { mainnet: { factory: RECORDED } } })
    await expect(resolveAccountFactoryForDeploy(base({ l1: makeClient() }))).rejects.toThrow(
      /carries no code/,
    )
  })

  it("aborts an unarmed run when the key is missing, without deploying or writing", async () => {
    seed({ l1Addresses: { mainnet: { token: L1(1) } } })
    const opts = base()
    await expect(resolveAccountFactoryForDeploy(opts)).rejects.toThrow(
      new RegExp(ALLOW_MAINNET_FACTORY_DEPLOY_ENV),
    )
    expect(opts.deployFactory).not.toHaveBeenCalled()
    expect(readAll()).toEqual({ l1Addresses: { mainnet: { token: L1(1) } } })
  })

  it('arms on exactly "1" — a generic truthy value must not trip an irreversible CREATE', async () => {
    seed({ l1Addresses: {} })
    process.env[ALLOW_MAINNET_FACTORY_DEPLOY_ENV] = "true"
    const opts = base()
    await expect(resolveAccountFactoryForDeploy(opts)).rejects.toThrow(
      new RegExp(ALLOW_MAINNET_FACTORY_DEPLOY_ENV),
    )
    expect(opts.deployFactory).not.toHaveBeenCalled()
  })

  it("deploys once when armed, records the address, and flags the run as provisioned", async () => {
    seed({ l1Addresses: { mainnet: { token: L1(1) } } })
    process.env[ALLOW_MAINNET_FACTORY_DEPLOY_ENV] = "1"
    const opts = base()
    const result = await resolveAccountFactoryForDeploy(opts)
    expect(result).toEqual({ factory: FRESH, provisioned: true })
    expect(opts.deployFactory).toHaveBeenCalledTimes(1)
    expect(readAll().l1Addresses.mainnet).toEqual({ token: L1(1), factory: FRESH })
  })

  it("refuses to record a deployed address that carries no code", async () => {
    seed({ l1Addresses: {} })
    process.env[ALLOW_MAINNET_FACTORY_DEPLOY_ENV] = "1"
    const l1 = liveClient(L1_CHAIN_ID.MAINNET)
    l1.getCode.mockResolvedValue("0x" as Hex) // the CREATE reorged out or the receipt lied
    await expect(resolveAccountFactoryForDeploy(base({ l1 }))).rejects.toThrow(/did not land/)
    expect(readAll()).toEqual({ l1Addresses: {} })
  })

  it("propagates a deploy failure without writing", async () => {
    seed({ l1Addresses: {} })
    process.env[ALLOW_MAINNET_FACTORY_DEPLOY_ENV] = "1"
    const opts = base({
      deployFactory: vi.fn<() => Promise<Hex>>().mockRejectedValue(new Error("nonce too low")),
    })
    await expect(resolveAccountFactoryForDeploy(opts)).rejects.toThrow(/nonce too low/)
    expect(readAll()).toEqual({ l1Addresses: {} })
  })

  it("carries the deployed address and recovery steps when recording fails", async () => {
    seed({ l1Addresses: {} })
    process.env[ALLOW_MAINNET_FACTORY_DEPLOY_ENV] = "1"
    const opts = base({
      // The CREATE lands, then the record vanishes before the write — the address must survive
      // in the error, and re-running armed must be called out as the wrong recovery.
      deployFactory: vi.fn<() => Promise<Hex>>().mockImplementation(async () => {
        rmSync(registryPath)
        return FRESH
      }),
    })
    await expect(resolveAccountFactoryForDeploy(opts)).rejects.toThrow(
      new RegExp(`deployed at ${FRESH}.*by hand`, "s"),
    )
  })
})
