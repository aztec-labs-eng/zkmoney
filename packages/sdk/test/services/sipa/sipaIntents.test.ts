/** The factories, the table and the subsidy as the wallet reads them for a sweep route. */
import { describe, expect, it, vi } from "vitest"
import { ForwardingTableAbi } from "@oxide/l1-contracts"
import { ContractFunctionRevertedError, type Address, type PublicClient } from "viem"
import {
  readDepositSIPAImplementation,
  readDepositSubsidyConfig,
  readSipaFactoryOfClone,
  readSweepRouteLiveness,
} from "../../../src/services/sipa/sipaIntents.js"

const addr = (tag: string) => `0x${tag.padStart(40, "0")}` as Address
const FACTORY = addr("fac")
const TABLE = addr("7ab1e")
const TOKEN = addr("70")
const SUBSIDY = addr("5b5")
const PORTAL = addr("90")
const BENEFICIARY = addr("be")
const IMPL = addr("1491")
const CLONE = addr("c10e")
const ZERO = addr("")
const TIP = 5n * 10n ** 17n
const ONE_ETH = 10n ** 18n

type Config = [bigint, bigint, bigint]
const CONFIG: Config = [TIP, 10_000n * ONE_ETH, ONE_ETH]
const ROW: [Address, Address, bigint, bigint] = [PORTAL, BENEFICIARY, 0n, TIP]
const ROUTE = {
  forwardingTable: TABLE,
  token: TOKEN,
  depositSubsidy: SUBSIDY,
  sipaFactory: FACTORY,
  intent: "add-passkey" as const,
}

function fakeClient(
  opts: {
    row?: [Address, Address, bigint, bigint] | null
    config?: Config
    balance?: bigint
    implementation?: Address
    /** The factories whose `isSIPA` holds for every clone. */
    vouching?: Address[]
  } = {},
) {
  const {
    row = ROW,
    config = CONFIG,
    balance = 50n * ONE_ETH,
    implementation = IMPL,
    vouching = [],
  } = opts
  return {
    readContract: vi.fn(async ({ address, functionName }: Record<string, string>) => {
      switch (functionName) {
        case "rowFor":
          if (!row)
            throw new ContractFunctionRevertedError({ abi: ForwardingTableAbi, functionName })
          return row
        case "$depositConfig":
          return config
        case "balanceOf":
          return balance
        case "IMPLEMENTATION":
          return implementation
        case "isSIPA":
          return vouching.includes(address as Address)
        default:
          throw new Error(`unexpected read ${functionName}`)
      }
    }),
  }
}

const client = (fake: ReturnType<typeof fakeClient>) => fake as unknown as PublicClient

describe("readSweepRouteLiveness", () => {
  it("names the first reason a deposit route is dead", async () => {
    const dead = async (fake: ReturnType<typeof fakeClient>) => {
      const liveness = await readSweepRouteLiveness(client(fake), {
        ...ROUTE,
        intent: "deposit",
      })
      return liveness.live ? "live" : liveness.reason
    }
    expect(await dead(fakeClient({ row: null, balance: 0n }))).toBe(
      "the forwarding table has no row for the token and factory",
    )
    expect(await dead(fakeClient({ config: [0n, 0n, ONE_ETH] }))).toBe(
      "the subsidy pays no relayer profit",
    )
    expect(
      await dead(fakeClient({ row: [PORTAL, BENEFICIARY, 0n, 0n], config: [TIP, 0n, ONE_ETH] })),
    ).toBe("the row's tip is zero, so the subsidy pays no relayer profit")
    expect(await dead(fakeClient({ config: [TIP, 0n, ONE_ETH], balance: 0n }))).toBe(
      "the subsidy's cap is zero",
    )
    expect(await dead(fakeClient({ balance: 0n }))).toBe("the subsidy holds none of the token")
  })

  it("gates an add-passkey route on its row and tip alone: the subsidy pays nothing for it", async () => {
    const unfunded = fakeClient({ config: [0n, 0n, ONE_ETH], balance: 0n })
    expect(await readSweepRouteLiveness(client(unfunded), ROUTE)).toMatchObject({ live: true })

    const untipped = fakeClient({ row: [PORTAL, BENEFICIARY, 0n, 0n] })
    expect(await readSweepRouteLiveness(client(untipped), ROUTE)).toEqual({
      live: false,
      reason: "the row's tip is zero, so no relayer is paid",
    })
  })
})

describe("readSipaFactoryOfClone", () => {
  it("names the first factory that vouches for the clone, else none", async () => {
    const OTHER = addr("fad")
    const fake = fakeClient({ vouching: [OTHER] })
    expect(await readSipaFactoryOfClone(client(fake), [FACTORY, OTHER], CLONE)).toBe(OTHER)
    expect(await readSipaFactoryOfClone(client(fake), [FACTORY], CLONE)).toBeNull()
  })
})

describe("readDepositSIPAImplementation", () => {
  it("returns the factory's implementation and refuses a factory without one", async () => {
    expect(await readDepositSIPAImplementation(client(fakeClient()), FACTORY)).toBe(IMPL)
    await expect(
      readDepositSIPAImplementation(client(fakeClient({ implementation: ZERO })), FACTORY),
    ).rejects.toThrow("has no implementation")
  })
})

describe("readDepositSubsidyConfig", () => {
  it("names the subsidy's tuple", async () => {
    expect(await readDepositSubsidyConfig(client(fakeClient()), SUBSIDY)).toEqual({
      targetRelayerProfit: TIP,
      maxSubsidyPerOperation: 10_000n * ONE_ETH,
      minCreditedAmount: ONE_ETH,
    })
  })
})
