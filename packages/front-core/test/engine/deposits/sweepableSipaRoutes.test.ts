// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Address, PublicClient } from "viem"
import { deploymentOfTuples, type OxideDeploymentTable } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SipaSweepRoute } from "@obsidion/sdk"
import { sweepableSipaRoutes } from "../../../src/engine/deposits/sipaSweepRoutes"

const FIRST = `0x${"7e".repeat(20)}` as Address
const SECOND = `0x${"8e".repeat(20)}` as Address
const TABLE = `0x${"fb".repeat(20)}` as Address
const SIPA = `0x${"5a".repeat(20)}` as Address
const FEE = 10n
const CAP = 1_000n

const tuple = (token: string, byte: string): OxideEnvTuple =>
  ({
    version: "v6.0.0",
    gitSha: "",
    timestamp: "2026-10-14T00:00:00.000Z",
    deployedAt: "2026-10-14T00:00:00.000Z",
    portal: `0x${byte.repeat(20)}`,
    token,
    underlying: token,
    l2Token: `0x${byte.repeat(32)}`,
    enclaveUrl: "https://enclave.example/rpc",
    pcr0: "",
    rollupVersion: "1",
    forwardingTable: TABLE,
    feeToken: FIRST,
    depositSubsidy: `0x${"d5".repeat(20)}`,
  } as OxideEnvTuple)

const TUPLES = [tuple(FIRST, "10"), tuple(SECOND, "11")] as [OxideEnvTuple, OxideEnvTuple]

function table(): OxideDeploymentTable {
  const deployment = deploymentOfTuples(TUPLES)
  return {
    deployment,
    rows: deployment.bridges.map((bridge) => ({
      bridge,
      intents: { deposit: { sweepTip: FEE - 1n, beneficiaryFee: 1n } },
      txAmountCap: CAP,
    })),
  }
}

const ROUTES: SipaSweepRoute[] = TUPLES.map((t) => ({
  token: t.token as Address,
  portal: t.portal as Address,
  depositSubsidy: t.depositSubsidy as Address,
}))

const INTENT_ARGS = {
  implementation: `0x${"c1".repeat(20)}`,
  intentHash: `0x${"00".repeat(32)}`,
  recoveryCommitment: `0x${"00".repeat(32)}`,
  resweepable: true,
  rollupVersion: 1n,
  forwardingTable: TABLE,
} as never

/** The routes a broadcast of the address names while it holds `balances`. */
const held = (balances: Record<Address, bigint>, args: never = INTENT_ARGS) =>
  sweepableSipaRoutes(
    {
      config: { l1ChainId: 31337 },
      chain: {
        sipaDeploymentTable: () => ({ read: async () => table() }),
        tokenMetadata: () => ({ read: async () => ({ symbol: "T", decimals: 18 }) }),
      } as never,
    },
    {
      readContract: async ({ address }: { address: Address }) => balances[address] ?? 0n,
    } as unknown as PublicClient,
    TUPLES[0],
    { address: SIPA, args },
    "deposit",
    ROUTES,
  )

describe("sweepableSipaRoutes", () => {
  it("names only the tokens the address holds", async () => {
    expect(await held({ [SECOND]: 500n })).toEqual([ROUTES[1]])
    expect(await held({ [FIRST]: 500n, [SECOND]: 500n })).toEqual(ROUTES)
  })

  it("names no token held at or under the fee, or past the cap once the fee is paid", async () => {
    expect(await held({})).toEqual([])
    expect(await held({ [FIRST]: FEE, [SECOND]: CAP + FEE + 1n })).toEqual([])
    expect(await held({ [FIRST]: FEE + 1n, [SECOND]: CAP + FEE })).toEqual(ROUTES)
  })

  it("keeps a legacy address's one route, which no table prices", async () => {
    const legacy = { recoveryAddress: SIPA } as never
    expect(await held({}, legacy)).toEqual(ROUTES)
  })
})
