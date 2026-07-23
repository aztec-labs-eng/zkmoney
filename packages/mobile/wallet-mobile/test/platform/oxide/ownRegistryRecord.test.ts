// Shared own-record read: TTL cache semantics (successes cached — including null
// records — failures never; predicted account cached indefinitely).
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { Network } from "@obsidion/core/constants"

vi.mock("@oxide/l1-contracts", () => ({ getUser: vi.fn() }))
vi.mock("@obsidion/sdk", () => ({ ContractService: {} }))
vi.mock("../../../src/platform/oxide/oxideRegistrationDeps", () => ({
  resolveOxideAccountFactory: async (deps: { tuple: { accountFactory?: string } }) =>
    deps.tuple.accountFactory,
  createOxideL1Reader: vi.fn(),
}))

import {
  bustOwnRegistryRecordCaches,
  readOwnRegistryUser,
  type OwnRegistryRecordDeps,
  type OwnRegistryUser,
} from "../../../src/platform/oxide/ownRegistryRecord"

const REGISTRY = "0x" + "10".repeat(20)
const FACTORY = "0x" + "20".repeat(20)
const ACCOUNT = ("0x" + "30".repeat(20)) as Address
const MSK = { toString: () => "0x1234abcd" }
const USER: OwnRegistryUser = {
  nameHash: "0x" + "aa".repeat(32),
  l2Address: "0x" + "11".repeat(32),
  rollupVersion: 7n,
}

function makeDeps(overrides: Partial<OwnRegistryRecordDeps> = {}) {
  const predictAccount = vi.fn(async () => ACCOUNT)
  const readUser = vi.fn(async (): Promise<OwnRegistryUser | null> => USER)
  let clock = 0
  const deps: OwnRegistryRecordDeps & { advance: (ms: number) => void } = {
    network: Network.SANDBOX,
    tuple: { registry: REGISTRY, accountFactory: FACTORY } as OxideEnvTuple,
    client: {} as OwnRegistryRecordDeps["client"],
    getSecretKey: async () => MSK,
    predictAccount,
    readUser,
    now: () => clock,
    advance: (ms) => {
      clock += ms
    },
    ...overrides,
  }
  return { deps, predictAccount, readUser }
}

beforeEach(() => {
  bustOwnRegistryRecordCaches()
})

describe("readOwnRegistryUser", () => {
  it("returns the predicted account + record", async () => {
    const { deps } = makeDeps()
    await expect(readOwnRegistryUser(deps)).resolves.toEqual({ account: ACCOUNT, user: USER })
  })

  it("caches the record within the TTL — one read serves both consumers", async () => {
    const { deps, readUser } = makeDeps()
    await readOwnRegistryUser(deps)
    deps.advance(49_000)
    await readOwnRegistryUser(deps)
    expect(readUser).toHaveBeenCalledTimes(1)
  })

  it("re-reads past the TTL", async () => {
    const { deps, readUser } = makeDeps()
    await readOwnRegistryUser(deps)
    deps.advance(51_000)
    await readOwnRegistryUser(deps)
    expect(readUser).toHaveBeenCalledTimes(2)
  })

  it("caches a null (unregistered) record too", async () => {
    const { deps, readUser } = makeDeps()
    readUser.mockResolvedValue(null)
    await expect(readOwnRegistryUser(deps)).resolves.toEqual({ account: ACCOUNT, user: null })
    await readOwnRegistryUser(deps)
    expect(readUser).toHaveBeenCalledTimes(1)
  })

  it("never caches a failed read — the next call retries", async () => {
    const { deps, readUser } = makeDeps()
    readUser.mockRejectedValueOnce(new Error("RPC down"))
    await expect(readOwnRegistryUser(deps)).rejects.toThrow("RPC down")
    await expect(readOwnRegistryUser(deps)).resolves.toEqual({ account: ACCOUNT, user: USER })
    expect(readUser).toHaveBeenCalledTimes(2)
  })

  it("predicts the account once — CREATE2 is deterministic", async () => {
    const { deps, predictAccount } = makeDeps()
    await readOwnRegistryUser(deps)
    deps.advance(120_000)
    await readOwnRegistryUser(deps)
    expect(predictAccount).toHaveBeenCalledTimes(1)
  })

  it("throws when the master secret is unavailable", async () => {
    const { deps } = makeDeps({ getSecretKey: async () => undefined })
    await expect(readOwnRegistryUser(deps)).rejects.toThrow("master secret unavailable")
  })

  it("throws when the manifest lacks a registry", async () => {
    const { deps } = makeDeps({ tuple: { accountFactory: FACTORY } as OxideEnvTuple })
    await expect(readOwnRegistryUser(deps)).rejects.toThrow("lacks registry")
  })
})
